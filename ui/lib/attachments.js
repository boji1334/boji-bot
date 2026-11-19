// Match the bounded server upload contract; these checks run before any network request.
export const ATTACHMENT_LIMITS = { fileBytes: 10 * 1024 * 1024, messageBytes: 20 * 1024 * 1024, files: 8, images: 4 };
export function clipboardFiles(data) {
  const files = Array.from(data?.files || []);
  if (files.length) return files;
  return Array.from(data?.items || []).filter(item => item.kind === "file").map(item => item.getAsFile()).filter(Boolean);
}
export function attachmentIssue(existing, incoming) {
  const all = [...existing, ...incoming];
  if (all.length > ATTACHMENT_LIMITS.files) return "count";
  if (incoming.some(f => !f.size || f.size > ATTACHMENT_LIMITS.fileBytes)) return "size";
  if (all.reduce((n, f) => n + f.size, 0) > ATTACHMENT_LIMITS.messageBytes) return "total";
  if (all.filter(f => /^image\/(png|jpeg|gif|webp)$/.test(f.type)).length > ATTACHMENT_LIMITS.images) return "images";
  return null;
}
