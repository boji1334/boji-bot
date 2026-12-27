// A gateway timeout or 5xx can happen after the server has accepted the POST.
export function isChatDeliveryUncertain(error) {
  const status = error?.status;
  return !(status >= 400 && status < 500 && status !== 408 && status !== 499);
}

// Positive delivery evidence only. Never clear an unsent draft just because its
// wording happens to equal an older message in history.
export function matchesDraftDelivery(receipt, { messages = [], live = [] } = {}) {
  // A collaboration needs its server-confirmed request ID, not matching words.
  if (receipt.status === "failed" || receipt.collaboration) return false;
  if (receipt.keyedGroup) return !!receipt.id && messages.some(item => item.role === "user" && item.groupRequestId === receipt.id);
  const texts = receipt.texts || [], files = receipt.draft.attachments || [];
  const same = item => {
    const text = String(item.userText ?? item.content ?? item.text ?? "").trim();
    const actual = item.userFiles || item.files || [];
    if (!files.length) return !!text && texts.includes(text) && !actual.length;
    const sameFiles = actual.length === files.length && files.every((f, i) => {
      const a = actual[i], name = a?.name || "";
      return Number(a?.size) === f.file.size && (name === f.file.name || name.endsWith("-" + f.file.name));
    });
    if (!sameFiles) return false;
    if (texts.includes(text)) return true;
    // Saved inbound content appends references to the exact uploaded paths.
    // Require those records, not an arbitrary startsWith match on user prose.
    return texts.some(original => {
      if (original && !text.startsWith(original + "\n")) return false;
      const lines = text.slice(original.length).trim().split("\n");
      return lines.length === actual.length && actual.every((f, i) => f.path && lines[i].startsWith("[") && lines[i].endsWith(String(f.path).split(/[\\/]/).at(-1) + "]"));
    });
  };
  if (Number.isFinite(receipt.afterId) && messages.some(m => m.role === "user" && !m.groupCollaborationId && Number(m.id) > receipt.afterId && same(m))) return true;
  const fresh = item => !!item.id && !receipt.liveIds.includes(item.id) && Number(item.startedAt) >= receipt.at - 2000 && same(item);
  return live.some(turn => fresh(turn) || (turn.interruptions || []).some(fresh));
}
