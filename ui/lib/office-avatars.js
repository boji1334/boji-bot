import {botIdentity} from "./bot-identity.js";
// Appearance only: identity selection stays in the shared sidebar charOf() resolver.
// Identity accents never change with workspace/task state. Exposed skin or shell
// and the actual clothes are separate: a portrait colour is not a body paint.
const ACCENTS = {
  blue: "#3299d0", yellow: "#dfb33c", green: "#6d9b68", red: "#c96d65",
  purple: "#9782b8", orange: "#d89353", boji: "#b89a59",
  law: "#8f7da7", health: "#78aaa0", finance: "#bba04e", code: "#589ca8",
  design: "#b48ca5", writing: "#ae947a", education: "#b7a17a", science: "#729cb7",
  data: "#719d9f", marketing: "#c08b71", cooking: "#b29a7d", translate: "#998caf",
};
// Resolve shading once at module load, not for every character/frame.
function shade(hex, amount) {
  const target = amount < 0 ? 0 : 255;
  return "#" + hex.slice(1).match(/../g).map(v => Math.round(parseInt(v, 16) + (target - parseInt(v, 16)) * Math.abs(amount)).toString(16).padStart(2, "0")).join("");
}
function outfit(style, top, shirt, trousers, shoes, trim) {
  return Object.freeze({
    style, top, topShade: shade(top, -0.18), topLight: shade(top, 0.16),
    shirt, trousers, trouserShade: shade(trousers, -0.18), shoes, trim,
    sole: "#a4aaa0", outline: "#374740",
  });
}
// Small, reusable canvas palettes, not new images or generated per-Bot assets.
// These are clothing choices only; an avatar never assigns a job or capability.
const CLOTHES = {
  boji: outfit("jacket", "#496f78", "#f6ead5", "#344151", "#e8ded0", "#d6b65e"),
  blue: outfit("jacket", "#536b84", "#e7f0ec", "#303e51", "#e4ded2", "#63b6d8"),
  yellow: outfit("knit", "#4d657d", "#f4ecd9", "#354858", "#e8dfcc", "#dfb33c"),
  green: outfit("jacket", "#d7d8bf", "#f4efdc", "#4b6254", "#655847", "#74966c"),
  red: outfit("knit", "#dacbb2", "#f7efdf", "#514955", "#e4dccb", "#b46a60"),
  purple: outfit("jacket", "#73627e", "#f0e5d8", "#3f465d", "#dfd8cd", "#bba4c5"),
  orange: outfit("jacket", "#9c7256", "#f1e5ce", "#3f5360", "#e6d9c6", "#dcac68"),
  law: outfit("jacket", "#514e65", "#eae6dc", "#373e4d", "#574e4c", "#b5a09a"),
  health: outfit("coat", "#e3e9df", "#7ca7a0", "#4f6e6d", "#c9cfc4", "#4e9285"),
  finance: outfit("jacket", "#4e5c5c", "#f2e5cb", "#343d45", "#6d5a45", "#d3b86c"),
  code: outfit("knit", "#516e76", "#e8e6d7", "#374554", "#c7c9bd", "#78acae"),
  design: outfit("apron", "#eee0cf", "#faf0df", "#5a5963", "#665652", "#8d6e91"),
  writing: outfit("knit", "#95816d", "#f2e7d4", "#43594e", "#715a48", "#c4b18f"),
  education: outfit("jacket", "#b49d79", "#f4e8d1", "#536276", "#706052", "#d3b765"),
  science: outfit("coat", "#e0e7de", "#7b9fb2", "#42566a", "#c9cdbd", "#547e99"),
  data: outfit("jacket", "#5d8181", "#e8ead8", "#3e4c5e", "#d3d5c6", "#acc0b1"),
  marketing: outfit("jacket", "#9e776a", "#f0e3d3", "#4b5263", "#6b5a55", "#d8af7f"),
  cooking: outfit("apron", "#eee6d7", "#fbf3df", "#554f4c", "#64574c", "#7e9786"),
  translate: outfit("knit", "#8c7f9d", "#f3e9dd", "#475268", "#ddd8ce", "#c0a9bb"),
};
// Match the actual exposed face/shell, not an antenna, crown, accessory or UI
// accent. E.g. health is silver, finance is green and law is navy in their art.
const MATERIAL_COLORS = {
  boji: "#f3c8a7", blue: "#29a6d7", yellow: "#f1c52f", green: "#29b56c",
  red: "#d62e3d", purple: "#ad45d5", orange: "#e9a354", law: "#344361",
  health: "#d2d9d4", finance: "#29633e", code: "#627c85", design: "#e46664",
  writing: "#ddc79d", education: "#efb07f", science: "#2ab8a2", data: "#8298a8",
  marketing: "#d9367a", cooking: "#9e663c", translate: "#883352",
};
const MATERIALS = Object.fromEntries(Object.keys(ACCENTS).map(key => {
  // Boji's hands/neck match the peach skin in boji.png, never the gold crown.
  const color = MATERIAL_COLORS[key];
  return [key, Object.freeze({ kind: key === "boji" ? "skin" : "shell", color, shade: shade(color, -0.15) })];
}));
export function officeAvatarSource(key) {
  return Object.hasOwn(ACCENTS, key) ? `/amb/static/design/bots/${key === "boji" ? "boji.png" : key + ".webp"}` : null;
}
export function officeAvatarDescriptor(key, character) {
  const src = officeAvatarSource(key);
  if (!src || !character) return null;
  return {
    key, src, color: botIdentity(key).trim, identity: botIdentity(key), portrait: !!character.portrait,
    material: MATERIALS[key], clothes: CLOTHES[key],
    eyes: (character.eyes || []).map(([x, y]) => [x, y]), r: character.r || 0,
  };
}
