import {html} from "./ui.js";
import {BotAvatar} from "./avatar.js";
export function GroupAvatars({ bots, size = 22, pile }) {
  const shown = bots.slice(0, pile ? 2 : 4);
  return html`<span class=${`group-avatars${pile ? " pile" : ""}`} style=${{ "--ga-size": `${size}px` }} aria-hidden="true">
    ${shown.map((b) => html`<span class="ga" key=${b.id}><${BotAvatar} bot=${b} size=${pile ? Math.round(size * 0.68) : size} /></span>`)}
  </span>`;
}

