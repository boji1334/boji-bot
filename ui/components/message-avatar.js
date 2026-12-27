import { useEffect, useRef, useState } from "preact/hooks";
import { html } from "./ui.js";
import { BotAvatar } from "./avatar.js";
import { watchVisibleMotion } from "../lib/visible-motion.js";

// A fixed gutter avoids reflow when a visible avatar is mounted or a tab wakes.
export function MessageAvatar({ bot, live = false, waiting = false, stopping = false, text = "" }) {
  const target = useRef(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => watchVisibleMotion(target.current, setVisible, { staticContent: true }), []);
  const state = !live ? "idle" : waiting ? "waiting" : stopping ? "working" : text ? "replying" : "thinking";
  return html`<span ref=${target} class="reply-avatar" aria-hidden="true" data-bot-id=${bot.id} data-state=${state}>
    ${visible && html`<${BotAvatar} bot=${bot} size=${32} state=${state} lively />`}
  </span>`;
}
