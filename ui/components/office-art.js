// Original code-native pixel artwork. SVG geometry is decorative; actions are native HTML buttons.
import { html } from "./ui.js";
import { officePalette } from "../lib/office.js";

function Plant({ x = 0, y = 0 }) {
  return html`<g transform=${`translate(${x} ${y})`}>
    <path fill="var(--office-leaf-dark)" d="M16 0h8v12h8v8h8v12H24v12h-8V28H0V16h8v8h8z" />
    <path fill="var(--office-leaf)" d="M16 4h4v20h12v4H20v12h-4V24H8v-4h8z" />
    <path fill="var(--office-pot)" d="M8 40h24v8h-4v16H12V48H8z" />
    <path fill="var(--office-pot-light)" d="M12 44h16v4H12z" />
  </g>`;
}
export function OfficeWall() {
  return html`<svg class="office-wall" viewBox="0 0 960 136" preserveAspectRatio="xMidYMid slice" shape-rendering="crispEdges" aria-hidden="true">
    <path fill="var(--office-wall)" d="M0 0h960v136H0z" />
    <path fill="var(--office-wall-trim)" d="M0 120h960v16H0zM0 112h960v4H0z" />
    ${[68, 740].map(x => html`<g transform=${`translate(${x} 24)`}>
      <rect width="152" height="80" fill="var(--office-ink)" />
      <path fill="var(--office-window)" d="M8 8h136v64H8z" />
      <path fill="var(--office-cloud)" d="M16 16h28v4H16zM96 28h36v4H96zM68 12h24v4H68z" />
      <path fill="var(--office-skyline)" d="M8 56h12V40h20v12h16V28h20v32h16V44h24v12h28v16H8z" />
      <path fill="var(--office-wall-trim)" d="M72 4h8v72H72zM4 40h144v4H4zM0 80h160v8H0z" />
    </g>`)}
    <path fill="var(--office-sign-shadow)" d="M334 36h292v60H334z" />
    <path fill="var(--office-sign)" d="M328 30h292v60H328z" />
    <path fill="var(--office-signal)" d="M344 46h8v8h-8z" />
    <text x="476" y="59" text-anchor="middle" fill="var(--office-sign-text)" class="office-sign-title">BOJI BOT OFFICE</text>
    <text x="476" y="77" text-anchor="middle" fill="var(--office-sign-text)" class="office-sign-sub">A LITTLE ROOM. REAL WORK.</text>
    <g transform="translate(656 40)" fill="var(--office-ink)"><path d="M4 0h24v4h4v24h-4v4H4v-4H0V4h4z" /><path fill="var(--office-paper)" d="M4 4h24v24H4z" /><path d="M14 8h4v8h8v4H14z" /></g>
  </svg>`;
}
export function OfficeDesk({ id, state = "idle", vacant = false }) {
  const waiting = state === "waiting";
  const asleep = state === "idle";
  const live = state === "working";
  const badge = waiting ? "!" : state === "attention" ? "!" : state === "offline" ? "×" : state === "unknown" ? "?" : "";
  return html`<svg class=${`office-desk-art palette-${officePalette(id)}`} viewBox="0 0 240 184" shape-rendering="crispEdges" aria-hidden="true">
    <path fill="var(--office-rug-edge)" d="M28 140h188v28H28z" />
    <path fill="var(--office-rug)" d="M32 144h180v20H32z" />
    <path fill="var(--office-shadow)" d="M42 154h152v8H42z" />
    <path fill="var(--office-desk-edge)" d="M42 126h8v26h-8zM190 126h8v26h-8z" />
    <path fill="var(--office-chair)" d="M96 78h52v8h4v42H92V86h4z" />
    <path fill="var(--office-chair-light)" d="M100 84h44v40h-44z" />
    <path fill="var(--office-chair)" d="M112 130h20v20h-20zM100 148h44v4h-44zM100 152h8v4h-8zM136 152h8v4h-8z" />
    ${!vacant && html`<g class="office-person">
      <path fill="var(--office-shirt, var(--muted))" d="M108 94h28v8h8v26h-44v-26h8z" />
      <g class="office-head">
        <path fill="var(--office-hair)" d="M108 54h28v4h4v28h-4v4h-28v-4h-4V58h4z" />
        <path fill="var(--office-skin)" d="M108 66h28v20h-4v8h-20v-8h-4zM104 74h4v8h-4zM136 74h4v8h-4z" />
        <path fill="var(--office-hair)" d="M108 62h28v8h-8v-4h-8v4h-12z" />
        <path fill="var(--office-ink)" d=${asleep ? "M112 76h8v2h-8zM128 76h8v2h-8z" : "M112 74h4v4h-4zM128 74h4v4h-4z"} />
        <path fill="var(--office-blush)" d="M108 82h6v2h-6zM130 82h6v2h-6z" />
        <path fill="var(--office-ink)" d="M120 84h8v2h-8z" />
      </g>
      ${waiting && html`<g class="office-raised-hand"><path fill="var(--office-shirt, var(--muted))" d="M136 98h12V80h8v28h-20z" /><path fill="var(--office-skin)" d="M148 64h8v4h4v12h-12z" /></g>`}
    </g>`}
    <path fill="var(--office-desk-top)" d="M34 108h172v24H34z" />
    <path fill="var(--office-desk-light)" d="M34 108h172v4H34z" />
    <path fill="var(--office-desk-edge)" d="M34 132h172v8H34z" />
    <path fill="var(--office-ink)" d="M100 86h56v34h-56zM124 120h8v4h-8zM112 124h32v4h-32z" />
    <path fill="var(--office-monitor)" d="M104 90h48v26h-48z" />
    ${live && html`<g class="office-code" fill="var(--office-code)"><path d="M108 96h4v4h-4zM116 96h28v2h-28zM108 104h18v2h-18z" /><path class="office-code-line" d="M116 110h26v2h-26z" /><path class="office-code-cursor" d="M134 104h4v4h-4z" /></g>`}
    ${!live && !vacant && html`<path fill="var(--office-screen-idle)" d="M120 100h4v4h-4zM132 100h4v4h-4zM124 108h8v2h-8z" />`}
    <path fill="var(--office-keyboard)" d="M106 129h44v3h-44z" />
    ${!vacant && html`<g fill="var(--office-skin)"><path class="office-typing-left" d="M92 112h8v8h10v6H92z" />${!waiting && html`<path class="office-typing-right" d="M154 112h8v14h-18v-6h10z" />`}</g>`}
    <path fill="var(--office-paper)" d="M52 116h24v12H52z" />
    <path fill="var(--office-pencil)" d="M56 118h16v2H56zM56 122h12v2H56z" />
    <path fill="var(--office-pot)" d="M180 112h10v12h-10zM190 114h4v6h-4z" />
    <path fill="var(--office-pot-light)" d="M180 110h10v2h-10z" />
    ${asleep && !vacant && html`<text class="office-sleep" x="152" y="56" fill="var(--office-rest)">z z</text>`}
    ${badge && !vacant && html`<g class="office-bubble"><path fill=${waiting || state === "attention" ? "var(--office-request)" : "var(--office-paper)"} d="M168 42h24v24h-16v4h-4v-4h-4z" /><text x="180" y="59" text-anchor="middle" fill="var(--office-ink)">${badge}</text></g>`}
  </svg>`;
}
export function OfficeLounge() {
  return html`<div class="office-lounge" aria-hidden="true">
    <svg viewBox="0 0 252 92" shape-rendering="crispEdges"><${Plant} x=${8} y=${20} />
      <path fill="var(--office-shadow)" d="M68 72h160v8H68z" />
      <path fill="var(--office-couch-dark)" d="M80 28h132v8h8v40h-8v4h-8v-8H88v8h-8V68H68V40h12z" />
      <path fill="var(--office-couch)" d="M84 32h124v28H84zM76 48h8v20h-8zM208 48h8v20h-8z" />
      <path fill="var(--office-couch-light)" d="M88 60h56v8H88zM148 60h56v8h-56z" />
      <path fill="var(--office-paper)" d="M92 38h20v16H92z" />
    </svg>
    <span class="office-lounge-word">TAKE A LITTLE BREAK.</span>
    <svg viewBox="0 0 168 92" shape-rendering="crispEdges"><${Plant} x=${116} y=${20} />
      <path fill="var(--office-desk-edge)" d="M20 36h68v40H20z" /><path fill="var(--office-desk-top)" d="M24 40h60v32H24z" />
      <path fill="var(--office-ink)" d="M32 12h36v24H32z" /><path fill="var(--office-monitor)" d="M36 16h28v12H36z" />
      <path fill="var(--office-paper)" d="M72 28h8v8h-8z" /><path fill="var(--office-desk-light)" d="M24 52h60v4H24z" />
    </svg>
  </div>`;
}
