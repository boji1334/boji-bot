import { matchesDraftDelivery } from "./composer-delivery.js";
// Drafts belong to the visible conversation, not the mounted input component.
// Text/metadata are tab-local; file bytes use IndexedDB (never JSON/base64).
const PREFIX = "amb-composer-draft-v1:";
const randomId = () => globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const browserStorage = () => { try { return globalThis.sessionStorage; } catch { return null; } };
export const composerDraftKey = (kind, id) => JSON.stringify([kind, String(id)]);
export const draftAttachment = file => ({ id: `draft-${randomId()}`, file });

export function indexedDraftFiles(indexedDB = globalThis.indexedDB) {
  let opening;
  const open = () => opening ||= new Promise((resolve, reject) => {
    if (!indexedDB) return reject(Error("Draft file storage unavailable"));
    const req = indexedDB.open("amb-composer-drafts-v1", 1);
    const timer = setTimeout(() => reject(Error("Draft file storage blocked")), 3000);
    req.onupgradeneeded = () => { if (!req.result.objectStoreNames.contains("files")) req.result.createObjectStore("files"); };
    req.onerror = () => { clearTimeout(timer); reject(req.error); };
    req.onblocked = () => { clearTimeout(timer); reject(Error("Draft file storage blocked")); };
    req.onsuccess = () => { clearTimeout(timer); req.result.onversionchange = () => req.result.close(); resolve(req.result); };
  });
  return {
    async read(keys) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction("files", "readonly"), rows = new Map();
        for (const key of keys) { const req = tx.objectStore("files").get(key); req.onsuccess = () => rows.set(key, req.result); }
        tx.oncomplete = () => resolve(rows); tx.onabort = tx.onerror = () => reject(tx.error || Error("Draft file read failed"));
      });
    },
    async write(added, removed) {
      const db = await open();
      return new Promise((resolve, reject) => {
        const tx = db.transaction("files", "readwrite"), store = tx.objectStore("files");
        for (const [key, file] of added) store.put({ blob: file, name: file.name, type: file.type, lastModified: file.lastModified }, key);
        for (const key of removed) store.delete(key);
        tx.oncomplete = resolve; tx.onabort = tx.onerror = () => reject(tx.error || Error("Draft file write failed"));
      });
    },
  };
}

export function createComposerDrafts({ storage = browserStorage(), files = indexedDraftFiles(), urls = globalThis.URL, namespace = undefined } = {}) {
  const entries = new Map();
  let fileWrites = 0;
  if (!namespace) {
    try { namespace = storage?.getItem(PREFIX + "tab"); if (!namespace) { namespace = randomId(); storage?.setItem(PREFIX + "tab", namespace); } }
    catch { /* Memory-only drafts still survive conversation switches. */ }
    namespace ||= randomId();
  }
  const storageKey = key => PREFIX + namespace + ":" + key;
  const fileKey = (key, id) => JSON.stringify([namespace, key, id]);
  const imageUrl = file => /^image\/(png|jpeg|gif|webp)$/.test(file?.type) ? urls?.createObjectURL?.(file) : null;
  const release = item => { if (item.url) urls?.revokeObjectURL?.(item.url); };
  const notify = e => { for (const fn of e.subs) fn(e.value); };
  const fileMetadata = ({ id, file }) => ({ id, file: { name: file.name, type: file.type, size: file.size, lastModified: file.lastModified } });
  const restoredFiles = items => Array.isArray(items) ? items.filter(f => typeof f?.id === "string" && typeof f.file?.name === "string").map(f => ({ ...f, pending: true, url: null })) : [];
  // Active drafts and in-flight submissions jointly own their blobs/URLs. Moving
  // an attachment out of the input is not the same as deleting the user's file.
  const owned = e => new Map([...e.submissions.filter(r => r.detached).flatMap(r => r.draft.attachments), ...e.value.attachments].map(f => [f.id, f]));
  const decorate = e => {
    e.value = { ...e.value, restoring: e.value.attachments.some(f => f.pending), recoveries: e.submissions.filter(r => r.detached && r.status !== "pending").map(r => ({ id: r.id, text: r.draft.text, attachments: r.draft.attachments.length, uncertain: r.status === "unknown", ...(r.collaboration ? { collaboration: true } : {}) })) };
  };
  function entry(key) {
    if (entries.has(key)) return entries.get(key);
    let saved;
    try { saved = JSON.parse(storage?.getItem(storageKey(key)) || "null"); } catch { /* A damaged cache is not a conversation reset. */ }
    const submissions = Array.isArray(saved?.submissions) ? saved.submissions.filter(r => r?.id && typeof r?.draft?.text === "string" && Array.isArray(r.draft.attachments) && Array.isArray(r.texts) && Array.isArray(r.liveIds)).map(r => ({ ...r,
      ...(r.detached ? { status: r.status === "pending" ? "unknown" : r.status, draft: { ...r.draft, attachments: restoredFiles(r.draft.attachments) } } : {}) })) : [];
    const e = { submissions, value: { text: typeof saved?.text === "string" ? saved.text : "", skills: Array.isArray(saved?.skills) ? saved.skills : [], attachments: restoredFiles(saved?.attachments).slice(0, 8),
      selection: saved?.selection || null, collaboration: saved?.collaboration ?? null, collaborationRevision: Number(saved?.collaborationRevision) || 0, error: "", textRevision: Number(saved?.textRevision) || 0, skillsRevision: Number(saved?.skillsRevision) || 0, attachmentsRevision: Number(saved?.attachmentsRevision) || 0 }, subs: new Set(), pending: Promise.resolve(), loading: null };
    decorate(e); entries.set(key, e); return e;
  }
  function save(key, e) {
    const v = e.value;
    try {
      if (!storage) throw Error("Draft metadata storage unavailable");
      if (!v.text && !v.skills.length && !v.attachments.length && !v.collaboration && !e.submissions.length) storage.removeItem(storageKey(key));
      else storage.setItem(storageKey(key), JSON.stringify({ text: v.text, skills: v.skills, selection: v.selection, collaboration: v.collaboration, collaborationRevision: v.collaborationRevision, textRevision: v.textRevision, skillsRevision: v.skillsRevision, attachmentsRevision: v.attachmentsRevision,
        submissions: e.submissions.map(r => ({ ...r, draft: { ...r.draft, attachments: r.draft.attachments.map(fileMetadata) } })), attachments: v.attachments.map(fileMetadata) }));
    } catch { e.value = { ...e.value, error: "storage" }; }
  }
  function queueFiles(key, e, added, removed) {
    if (!added.length && !removed.length) return;
    fileWrites++;
    e.pending = e.pending.then(() => files.write(added.map(f => [fileKey(key, f.id), f.file]), removed.map(f => fileKey(key, f.id))))
      .catch(() => { e.value = { ...e.value, error: "storage" }; notify(e); })
      .finally(() => { fileWrites--; });
  }
  function change(key, edit) {
    const e = entry(key), old = e.value, previous = owned(e), patch = edit(e) || {}, next = { ...old, ...patch };
    if (patch.text !== undefined && patch.text !== old.text) next.textRevision++;
    if (patch.skills !== undefined && patch.skills !== old.skills) next.skillsRevision++;
    if (patch.collaboration !== undefined && patch.collaboration !== old.collaboration) next.collaborationRevision++;
    if (patch.attachments) {
      next.attachments = patch.attachments.map(f => previous.get(f.id) || { ...f, url: f.url || imageUrl(f.file) });
      if (old.attachments.map(f => f.id).join() !== next.attachments.map(f => f.id).join()) next.attachmentsRevision++;
      if (!next.attachments.some(f => f.missing) && next.error === "files") next.error = "";
    }
    e.value = next;
    const present = owned(e), removed = [...previous.values()].filter(f => !present.has(f.id));
    removed.forEach(release);
    queueFiles(key, e, [...present.values()].filter(f => !previous.has(f.id) && !f.pending && !f.missing), removed);
    decorate(e); save(key, e); notify(e); return e.value;
  }
  const sameSubmission = (r, sent) => r.draft.textRevision === sent.textRevision && r.draft.text === sent.text && r.draft.attachments.length === sent.attachments.length && r.draft.attachments.every(f => sent.attachments.some(a => a.id === f.id));
  const clearSnapshot = (current, sent) => ({
    ...(current.textRevision === sent.textRevision && current.text === sent.text ? { text: "", selection: null } : {}),
    ...(current.skillsRevision === sent.skillsRevision ? { skills: [] } : {}),
    ...(current.collaboration && current.collaborationRevision === sent.collaborationRevision ? { collaboration: null } : {}),
    ...(sent.attachments.length ? { attachments: current.attachments.filter(f => !sent.attachments.some(a => a.id === f.id)) } : {}),
  });
  const store = {
    get: key => entry(key).value,
    subscribe(key, fn) { const e = entry(key); e.subs.add(fn); return () => e.subs.delete(fn); },
    load(key) {
      const e = entry(key), wanted = [...owned(e).values()].filter(f => f.pending);
      if (!wanted.length) return Promise.resolve(e.value);
      return e.loading ||= (async () => {
        let restored;
        try {
          const rows = await files.read(wanted.map(f => fileKey(key, f.id)));
          restored = new Map(wanted.map(item => {
            const row = rows.get(fileKey(key, item.id));
            if (!row?.blob) return [item.id, { ...item, pending: false, missing: true }];
            const file = new File([row.blob], row.name, { type: row.type, lastModified: row.lastModified });
            return [item.id, { id: item.id, file, url: imageUrl(file) }];
          }));
        } catch { restored = new Map(wanted.map(f => [f.id, { ...f, pending: false, missing: true }])); }
        const present = owned(e);
        for (const [id, value] of restored) if (!present.has(id)) release(value);
        e.value = { ...e.value, attachments: e.value.attachments.map(f => restored.get(f.id) || f) };
        for (const r of e.submissions) if (r.detached) r.draft = { ...r.draft, attachments: r.draft.attachments.map(f => restored.get(f.id) || f) };
        if (e.value.attachments.some(f => f.missing)) e.value = { ...e.value, error: "files" };
        decorate(e); save(key, e); notify(e); return e.value;
      })().finally(() => { e.loading = null; });
    },
    update: (key, patch) => change(key, () => patch),
    // Detach at submit time, before either upload or the first HTTP/SSE byte.
    // Keep a recoverable snapshot until positive acceptance. Only explicit
    // collaboration recovery can replay a POST, with the same immutable payload and key.
    submitting(key, sent, { texts = [sent.text.trim()], afterId = undefined, liveIds = [], at = Date.now(), detach = false, collaboration = undefined, keyedGroup = false } = {}) {
      const receipt = { id: randomId(), ...(keyedGroup ? {keyedGroup:true} : {}), texts: [...new Set(texts.map(t => String(t).trim()))], afterId: Number.isFinite(Number(afterId)) ? Number(afterId) : null, liveIds, at,
        detached: detach, status: "pending", cleared: undefined, ...(collaboration ? { collaboration } : {}), draft: { text: sent.text, textRevision: sent.textRevision, skillsRevision: sent.skillsRevision, skills: [...sent.skills], selection: sent.selection, collaboration: sent.collaboration, collaborationRevision: sent.collaborationRevision,
          attachments: [...sent.attachments] } };
      const value = change(key, e => { e.submissions.push(receipt); return detach ? clearSnapshot(e.value, sent) : {}; });
      receipt.cleared = { textRevision: value.textRevision, skillsRevision: value.skillsRevision, attachmentsRevision: value.attachmentsRevision, collaborationRevision: value.collaborationRevision };
      save(key, entry(key)); return receipt.id;
    },
    reconcile(key, history) {
      for (const receipt of [...entry(key).submissions]) if (matchesDraftDelivery(receipt, history)) store.accept(key, receipt.detached ? receipt.id : receipt.draft);
    },
    // Receipt IDs acknowledge detached inputs without touching a fresh draft,
    // even if the user deliberately types exactly the same sentence again.
    accept(key, sent) {
      return change(key, e => {
        const receipt = typeof sent === "string" ? e.submissions.find(r => r.id === sent) : e.submissions.find(r => sameSubmission(r, sent));
        if (typeof sent === "string" && !receipt) return {};
        e.submissions = e.submissions.filter(r => typeof sent === "string" ? r.id !== sent : !sameSubmission(r, sent));
        return receipt?.detached ? {} : clearSnapshot(e.value, typeof sent === "string" ? receipt.draft : sent);
      });
    },
    reject(key, id, { uncertain = false } = {}) {
      return change(key, e => {
        const r = e.submissions.find(r => r.id === id);
        if (!r?.detached) return {};
        r.status = uncertain ? "unknown" : "failed";
        const untouched = r.cleared && ["textRevision", "skillsRevision", "attachmentsRevision"].every(field => e.value[field] === r.cleared[field]);
        if (uncertain || !untouched || (r.cleared.collaborationRevision ?? 0) !== e.value.collaborationRevision) return {};
        e.submissions = e.submissions.filter(receipt => receipt.id !== id);
        return { text: r.draft.text, skills: r.draft.skills || [], selection: r.draft.selection, attachments: r.draft.attachments, collaboration: r.draft.collaboration ?? null };
      });
    },
    collaborationReceipt(key, id) {
      const r = entry(key).submissions.find(r => r.id === id && r.detached && r.status === "unknown" && r.collaboration);
      return r && { draft: r.draft, collaboration: r.collaboration };
    },
    // Explicit recovery appends a failed/unknown backup instead of overwriting
    // a newer draft. Keep the backup intact if the attachment limit would exceed.
    restore(key, id) {
      const e = entry(key), r = e.submissions.find(r => r.id === id && r.detached);
      if (!r) return false;
      if (r.collaboration) {
        // An uncertain attempt must be resolved by exact ID. A definitely failed
        // collaboration can only be recovered into an empty composer, with its roles.
        if (r.status !== "failed" || e.value.text || e.value.attachments.length || e.value.skills.length || e.value.collaboration) return false;
        change(key, e => {
          e.submissions = e.submissions.filter(receipt => receipt.id !== id);
          return { text: r.draft.text, attachments: r.draft.attachments, selection: r.draft.selection, collaboration: r.draft.collaboration };
        });
        return true;
      }
      if (e.value.collaboration) return false;
      const attachments = [...new Map([...e.value.attachments, ...r.draft.attachments].map(f => [f.id, f])).values()];
      if (attachments.length > 8) return false;
      change(key, e => {
        const text = [e.value.text, r.draft.text].filter((text, i, all) => text && all.indexOf(text) === i).join("\n\n");
        const skills = [...new Map([...e.value.skills, ...(r.draft.skills || [])].map(s => [s.path, s])).values()];
        e.submissions = e.submissions.filter(receipt => receipt.id !== id);
        return { text, skills, selection: null, attachments };
      });
      return true;
    },
    canReload() {
      if (fileWrites) return false;
      for (const e of entries.values()) {
        if (e.loading || e.value.error || e.submissions.some(r => r.status === "pending")) return false;
      }
      return true;
    },
    flush: key => entry(key).pending,
  };
  return store;
}
export const composerDrafts = createComposerDrafts();
