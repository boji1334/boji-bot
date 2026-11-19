// Sidebar projection: metadata only; never hydrate attachment bytes here.
export function composerDraftPreview(value) {
  const text = String(value?.text || "").replace(/\s+/g, " ").trim();
  const attachments = value?.attachments?.length || 0, skills = value?.skills?.length || 0;
  return text || attachments || skills ? { text: Array.from(text).slice(0, 140).join(""), attachments, skills } : null;
}
export const sameDraftPreview = (a, b) => a === b || !!a && !!b && a.text === b.text && a.attachments === b.attachments && a.skills === b.skills;
