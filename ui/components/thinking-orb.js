import { useEffect, useRef } from "preact/hooks";
import { html } from "./ui.js";
import { watchVisibleMotion } from "../lib/visible-motion.js";

// Two pentagonal rings and their poles form an icosahedron.
const vertices = [[0, -1, 0], [0, 1, 0]];
for (let ring = 0; ring < 2; ring++) {
  for (let i = 0; i < 5; i++) {
    const a = (2 * i + ring) * Math.PI / 5;
    vertices.push([2 * Math.cos(a) / Math.sqrt(5), (2 * ring - 1) / Math.sqrt(5), 2 * Math.sin(a) / Math.sqrt(5)]);
  }
}
const edges = [];
for (let i = 0; i < vertices.length; i++) {
  const [x, y, z] = vertices[i];
  for (let j = 0; j < i; j++) {
    const [u, v, w] = vertices[j];
    if (Math.hypot(x-u, y-v, z-w) < 1.1) edges.push([i, j]);
  }
}

// All visible indicators share one drawing per display frame. CSS supplies
// the contrast for the active theme; ticking does not rerender the chat.
const visible = new Set();
let frame = 0, tile, brush;
const BITMAP_SIZE = 96;
let pose = vertices, startPose, axis;
let startedAt = null, wakeTimer = 0, turnMs, turnRadians;

function randomAxis() {
  // Sample a direction uniformly over the sphere, including both spin directions.
  const z = 2 * Math.random() - 1;
  const azimuth = 2 * Math.PI * Math.random();
  const radius = Math.sqrt(1 - z * z);
  return [radius * Math.cos(azimuth), radius * Math.sin(azimuth), z];
}

function rotatePose(points, [ax, ay, az], radians) {
  const c = Math.cos(radians), s = Math.sin(radians);
  // Rodrigues' formula rotates every vertex around the same axis for this turn.
  return points.map(([x, y, z]) => {
    const along = (ax*x + ay*y + az*z) * (1 - c);
    return [
      x*c + (ay*z - az*y)*s + ax*along,
      y*c + (az*x - ax*z)*s + ay*along,
      z*c + (ax*y - ay*x)*s + az*along,
    ];
  });
}

function draw() {
  if (!tile) {
    tile = document.createElement("canvas");
    tile.width = tile.height = BITMAP_SIZE;
    brush = tile.getContext("2d");
    brush.scale(BITMAP_SIZE / 48, BITMAP_SIZE / 48);
  }
  brush.clearRect(0, 0, 48, 48);
  const points = pose.map(([x, y, z]) => {
    const screenY = .94*y - .342*z;
    return [24 + 20*x, 24 + 20*screenY, .342*y + .94*z];
  });
  brush.strokeStyle = brush.fillStyle = "#fff";
  brush.lineWidth = 1.45;
  for (const [a,b] of edges) {
    const p = points[a], q = points[b];
    brush.globalAlpha = .36 + .24 * (p[2]+q[2])/2;
    brush.beginPath(); brush.moveTo(p[0], p[1]); brush.lineTo(q[0], q[1]); brush.stroke();
  }
  for (const [x,y,z] of points) {
    brush.globalAlpha = .74 + .25*z;
    brush.beginPath(); brush.arc(x,y,2.35+.65*z,0,2*Math.PI); brush.fill();
  }
  brush.globalAlpha = 1;
}
function copy(ctx) {
  ctx.clearRect(0,0,BITMAP_SIZE,BITMAP_SIZE);
  ctx.drawImage(tile,0,0);
}
function tick(time) {
  frame = 0;
  if (!visible.size) return;
  if (startedAt === null) {
    startedAt = time;
    startPose = pose;
    axis = randomAxis();
    turnMs = 600 + Math.random() * 500;
    turnRadians = (55 + Math.random() * 70) * Math.PI / 180;
  }
  const progress = Math.min(1, (time - startedAt) / turnMs);
  pose = rotatePose(startPose, axis, turnRadians * (1 - Math.cos(Math.PI * progress)) / 2);
  draw();
  for (const ctx of visible) copy(ctx);
  if (progress < 1) {
    frame = requestAnimationFrame(tick);
  } else {
    startedAt = null;
    wakeTimer = setTimeout(() => {
      wakeTimer = 0;
      frame = requestAnimationFrame(tick);
    }, 850 + Math.random() * 500);
  }
}
export function ThinkingOrb() {
  const ref = useRef(null);
  useEffect(() => {
    const canvas = ref.current, ctx = canvas.getContext("2d");
    if (!ctx) return;
    if (!tile) draw();
    copy(ctx);
    const stop = () => {
      visible.delete(ctx);
      if (!visible.size) {
        cancelAnimationFrame(frame);
        clearTimeout(wakeTimer);
        frame = wakeTimer = 0;
        startedAt = null;
      }
    };
    const unwatch = watchVisibleMotion(canvas, active => {
      if (active) {
        visible.add(ctx);
        copy(ctx);
        if (!frame && !wakeTimer) frame = requestAnimationFrame(tick);
      } else stop();
    });
    return () => { unwatch(); stop(); };
  }, []);
  return html`<canvas ref=${ref} class="thinking-orb" width=${BITMAP_SIZE} height=${BITMAP_SIZE} aria-hidden="true"></canvas>`;
}
