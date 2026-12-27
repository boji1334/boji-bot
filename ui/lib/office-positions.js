// Visual-only browser checkpoints. Runtime state always comes from the server.
export const OFFICE_POSITION_KEY = "boji:office-positions:v1";
export const OFFICE_LAYOUT_ID = "chinese-studio-v6-two-levels";
const modes = new Set(["idle", "work", "ask", "sleep", "attention", "stuck"]);
const pair = v => Array.isArray(v) && v.length === 2 && v.every(n => Number.isInteger(n) && n >= 0 && n < 128);
export function decodeOfficePositions(raw, now = Date.now()) {
  try {
    const v = JSON.parse(raw);
    if (v?.layout !== OFFICE_LAYOUT_ID || !Number.isFinite(v.at) || v.at > now + 60000 || now - v.at > 7 * 86400000 || !Array.isArray(v.agents) || v.agents.length > 256) return {};
    return Object.fromEntries(v.agents.filter(a => a && typeof a.id === "string" && a.id.length <= 256 && modes.has(a.mode) && pair(a.home) && [a.x, a.y].every(n => Number.isFinite(n) && n >= 0 && n < 128) && (!a.spot || pair(a.spot))).map(a => [a.id, { id: a.id, mode: a.mode, home: a.home, x: a.x, y: a.y, spot: a.spot || null, until: Number.isFinite(a.until) ? Math.min(a.until, now + 60000) : 0, breakRemaining: Number.isFinite(a.breakRemaining) ? Math.max(0, Math.min(60, a.breakRemaining)) : undefined, poolCooldown: Number.isFinite(a.poolCooldown) ? Math.max(0, Math.min(300, a.poolCooldown)) : 0 }]));
  } catch { return {}; }
}
export function loadOfficePositions() {
  try { return decodeOfficePositions(localStorage.getItem(OFFICE_POSITION_KEY)); } catch { return {}; }
}
export function saveOfficePositions(agents, billiards) {
  try {
    const at = Date.now(), raw = JSON.stringify({ layout: OFFICE_LAYOUT_ID, at, agents: agents.slice(0, 256) });
    const clean = Object.values(decodeOfficePositions(raw, at));
    localStorage.setItem(OFFICE_POSITION_KEY, JSON.stringify({ layout: OFFICE_LAYOUT_ID, at, agents: clean }));
    if(billiards)localStorage.setItem(OFFICE_BILLIARDS_KEY,JSON.stringify({layout:OFFICE_LAYOUT_ID,at,floors:billiards}));
  } catch { /* A private/filled browser store never prevents using chat or the office. */ }
}

const OFFICE_BILLIARDS_KEY = 'boji:office-billiards:v1';
export function loadOfficeBilliards() {
  try {
    const raw=localStorage.getItem(OFFICE_BILLIARDS_KEY);if(!raw||raw.length>65536)return {};
    const saved=JSON.parse(raw),now=Date.now();
    if(saved.layout!==OFFICE_LAYOUT_ID||!Number.isFinite(saved.at)||saved.at>now+60000||now-saved.at>7*86400000||!saved.floors||typeof saved.floors!=='object'||Array.isArray(saved.floors))return {};
    return Object.fromEntries(Object.entries(saved.floors).filter(([key])=>/^(0|[1-9][0-9]?)$/.test(key)).slice(0,13));
  } catch { return {}; }
}
