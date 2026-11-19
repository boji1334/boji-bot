// Composer-only parsing. No network requests, shell expansion or arbitrary filesystem paths.
export const MAX_COMPOSER_SKILLS = 8;
export function skillToken(text, cursor = text.length) {
  const before = text.slice(0, cursor);
  const match = /(?:^|[\s\uFF08(])\$([^\s$]*)$/u.exec(before);
  if (!match) return null;
  return { query: match[1], start: before.lastIndexOf("$"), end: cursor };
}
export function skillChoices(catalog, query = "", selected = []) {
  const q = query.toLocaleLowerCase();
  const used = new Set(selected.map(s => s.path));
  const seen = new Set();
  return (catalog?.data || []).flatMap(x => x.skills || []).filter(s => {
    if (s.enabled !== true || typeof s.path !== "string" || !s.name || seen.has(s.path) || used.has(s.path)) return false;
    seen.add(s.path);
    return [s.name, s.description, s.interface?.displayName, s.interface?.shortDescription].some(v => String(v || "").toLocaleLowerCase().includes(q));
  }).slice(0, 50);
}
export function removeSkillToken(text, token) { return text.slice(0, token.start) + text.slice(token.end); }
export const skillMessage = (text, skills) => skills.length ? skills.map(s => "$" + s.name).join(" ") + "\n\n" + text : text;
