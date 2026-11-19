// Lazy scene-only textures. Each existing same-origin portrait is decoded once;
// two tiny head frames are reused across Bots and animation frames, then disposed.
import { officeAvatarSource } from "./office-avatars.js";
const SIZE = 96;
function canvas(makeCanvas, w = SIZE, h = SIZE) {
  const c = makeCanvas(); c.width = w; c.height = h; return c;
}
export function composeOfficeAvatar(image, descriptor, makeCanvas = () => document.createElement("canvas")) {
  const width = image.naturalWidth, height = image.naturalHeight;
  if (!width || !height || width > 8192 || height > 4096 || (!descriptor.portrait && width !== height * 8)) throw new Error("Invalid avatar texture");
  const base = canvas(makeCanvas), b = base.getContext("2d");
  b.imageSmoothingEnabled = true; b.imageSmoothingQuality = "high";
  if (descriptor.portrait) b.drawImage(image, 0, 0, width, height, 0, 0, SIZE, SIZE);
  else for (const layer of [1, 2, 3, 0]) b.drawImage(image, layer * height, 0, height, height, 0, 0, SIZE, SIZE);
  const pixels = b.getImageData(0, 0, SIZE, SIZE).data;
  let left = SIZE, top = SIZE, right = -1, bottom = -1;
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) if (pixels[(y * SIZE + x) * 4 + 3] > 8) {
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
  }
  if (right < left) throw new Error("Empty avatar texture");
  const w = right - left + 1, h = bottom - top + 1;
  const frame = closed => {
    const target = canvas(makeCanvas, w, h), c = target.getContext("2d");
    c.drawImage(base, left, top, w, h, 0, 0, w, h);
    if (!descriptor.portrait) {
      const r = descriptor.r * SIZE / 100;
      c.fillStyle = c.strokeStyle = "#ecfaff"; c.lineWidth = Math.max(1, r * 0.42); c.lineCap = "round";
      for (const [ex, ey] of descriptor.eyes) {
        const x = ex * SIZE / 100 - left, y = ey * SIZE / 100 - top;
        c.beginPath();
        if (closed) { c.moveTo(x - r, y); c.quadraticCurveTo(x, y + r * 0.7, x + r, y); c.stroke(); }
        else { c.arc(x, y, r, 0, Math.PI * 2); c.fill(); }
      }
    }
    return target;
  };
  const open = frame(false), closed = descriptor.portrait ? open : frame(true);
  base.width = base.height = 1;
  return { key: descriptor.key, open, closed, width: w, height: h };
}
export function createOfficeAvatarCache({ onReady = () => {}, makeImage = () => new Image(), makeCanvas = () => document.createElement("canvas") } = {}) {
  const entries = new Map(); let disposed = false, requests = 0;
  return {
    get(descriptor) {
      if (disposed || !descriptor || descriptor.src !== officeAvatarSource(descriptor.key) || !descriptor.src) return null;
      const previous = entries.get(descriptor.key);
      if (previous) return previous.texture;
      const image = makeImage(), entry = { image, texture: null, failed: false };
      entries.set(descriptor.key, entry); requests++;
      const detach = () => { image.onload = image.onerror = null; entry.image = null; };
      image.onload = () => {
        if (disposed) { detach(); return; }
        try { entry.texture = composeOfficeAvatar(image, descriptor, makeCanvas); }
        catch { entry.failed = true; }
        detach(); onReady();
      };
      image.onerror = () => { entry.failed = true; detach(); if (!disposed) onReady(); };
      image.decoding = "async"; image.src = descriptor.src;
      return null;
    },
    stats() { return { requests, entries: entries.size, ready: [...entries.values()].filter(e => e.texture).length, failed: [...entries.values()].filter(e => e.failed).length, disposed }; },
    dispose() {
      if (disposed) return; disposed = true;
      for (const entry of entries.values()) {
        if (entry.image) { entry.image.onload = entry.image.onerror = null; entry.image.removeAttribute("src"); entry.image = null; }
        if (entry.texture) for (const c of new Set([entry.texture.open, entry.texture.closed])) c.width = c.height = 1;
      }
      entries.clear();
    },
  };
}
