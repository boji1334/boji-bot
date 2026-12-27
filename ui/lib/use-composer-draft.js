import { useLayoutEffect, useMemo, useState } from "preact/hooks";
import { composerDraftKey, composerDrafts } from "./composer-drafts.js";

export function useComposerDraft(kind, id) {
  const key = composerDraftKey(kind, id);
  const [value, setValue] = useState(() => composerDrafts.get(key));
  useLayoutEffect(() => {
    const off = composerDrafts.subscribe(key, setValue);
    setValue(composerDrafts.get(key)); void composerDrafts.load(key);
    return off; // Unmounting a composer never discards its draft or file URLs.
  }, [key]);
  const actions = useMemo(() => {
    const set = field => next => composerDrafts.update(key, { [field]: typeof next === "function" ? next(composerDrafts.get(key)[field]) : next });
    return { setText: set("text"), setSkills: set("skills"), setAttachments: set("attachments"), setCollaboration: set("collaboration"),
      rememberSelection: el => composerDrafts.update(key, { selection: { start: el.selectionStart, end: el.selectionEnd, direction: el.selectionDirection } }),
      snapshot: () => composerDrafts.get(key), accept: sent => composerDrafts.accept(key, sent),
      submitting: (sent, evidence) => composerDrafts.submitting(key, sent, evidence), reconcile: history => composerDrafts.reconcile(key, history),
      reject: (id, options) => composerDrafts.reject(key, id, options),
      collaborationReceipt: async id => { await composerDrafts.load(key); return composerDrafts.collaborationReceipt(key, id); },
      restore: async id => { const restored = composerDrafts.restore(key, id); if (restored) await composerDrafts.load(key); return restored; } };
  }, [key]);
  return { ...actions, value, blocked: value.restoring || value.attachments.some(f => f.missing) };
}
