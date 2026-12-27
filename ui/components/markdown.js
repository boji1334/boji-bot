// AST → Preact 节点。文本始终作为文本节点渲染；链接已在解析时经 safeHref 过滤。
import { h } from "preact";
import { useLayoutEffect, useMemo, useRef } from "preact/hooks";
import { parseMarkdown, updateMarkdownStream, linkify, tableColumns, tableTsv } from "../lib/markdown.js";
import { html, CopyButton } from "./ui.js";
import { t, useLang } from "../lib/i18n.js";
import { reducedMotion } from "../design/motion.js";

function Formula({ text, display = false }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const node = ref.current;
    let active = true;
    node.textContent = text;
    // KaTeX owns this node's children. Keep readable source if the chunk or formula fails.
    import("../vendor/katex/katex.js").then(({ default: katex }) => {
      if (active) katex.render(text, node, {
        displayMode: display,
        output: "mathml",
        trust: false,
        maxExpand: 500,
        maxSize: 25,
        strict: "ignore",
      });
    }).catch(() => {
      if (active) node.textContent = text;
    });
    return () => { active = false; };
  }, [text, display]);
  return h(display ? "div" : "span", { ref, class: display ? "math-display" : "math-inline" });
}

const MAX_REVEAL_APPEND = 320;
const MAX_REVEAL_CHUNKS = 8;
// Keep broken surrogate pairs and emoji/combining marks in the same text run.
const JOINED_SUFFIX = /^[\uDC00-\uDFFF\u200D\p{Mark}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}]/u;

function RevealText({ text, reveal, fresh }) {
  const previous = useRef(null);
  const view = useMemo(() => {
    const old = previous.current;
    if (old?.text === text) return old;
    const prefix = old?.text ?? "";
    const suffix = text.slice(prefix.length);
    const append = reveal && (old || fresh) && text.startsWith(prefix) && suffix
      && !prefix.endsWith("\u200d") && !JOINED_SUFFIX.test(suffix);
    const starts = append ? [...(old?.starts || []).slice(1 - MAX_REVEAL_CHUNKS), prefix.length] : [];
    return { text, starts };
  }, [text, reveal, fresh]);
  useLayoutEffect(() => { previous.current = view; }, [view]);
  return [text.slice(0, view.starts[0]), ...view.starts.map((start, i) =>
    h("span", { key: start, class: "reply-text-reveal" }, text.slice(start, view.starts[i + 1])))];
}

function inline(nodes, motion) {
  return nodes.map((n, i) => {
    if (typeof n === "string") return motion ? h(RevealText, { key: i, text: n, ...motion }) : n;
    switch (n.t) {
      case "br":
        return h("br", { key: i });
      case "code":
        return h("code", { key: i }, n.text);
      case "math":
        return h(Formula, { key: i, text: n.text });
      case "b":
        return h("strong", { key: i }, inline(n.c, motion));
      case "i":
        return h("em", { key: i }, inline(n.c, motion));
      case "s":
        return h("del", { key: i }, inline(n.c, motion));
      case "a":
        return h("a", { key: i, href: n.href, target: "_blank", rel: "noopener noreferrer" }, inline(n.c, motion));
      default:
        return null;
    }
  });
}

function CodeBlock({ lang, text }) {
  return html`<div class="codeblock">
    <div class="bar"><span class="lang">${lang || t("markdown.code")}</span><${CopyButton} text=${text} label=${t("markdown.copyCode")} /></div>
    <pre><code>${text}</code></pre>
  </div>`;
}

function renderBlock(b, key, motion) {
  switch (b.t) {
    case "p":
      return h("p", { key }, inline(b.c, motion));
    case "h":
      return h("h" + Math.min(4, b.level), { key }, inline(b.c, motion));
    case "hr":
      return h("hr", { key });
    case "code":
      return h(CodeBlock, { key, lang: b.lang, text: b.text });
    case "math":
      return h(Formula, { key, text: b.text, display: true });
    case "quote":
      return h("blockquote", { key }, blocks(b.c, motion));
    case "ul":
    case "ol":
      return h(b.t, { key, start: b.t === "ol" && b.start !== 1 ? b.start : undefined }, b.items.map((it, k) => h("li", { key: k }, inline(it.c, motion), it.sub.length ? blocks(it.sub, motion) : null)));
    case "table": {
      const columns = tableColumns(b);
      const cell = (tokens, index, header) => {
        const { align, numeric } = columns[index];
        return h(header ? "th" : "td", {
          key: index,
          scope: header ? "col" : undefined,
          style: align ? { textAlign: align } : undefined,
          "data-numeric": numeric ? "" : undefined,
        }, inline(tokens), header && index === columns.length - 1
          ? h(CopyButton, { text: () => tableTsv(b), label: t("markdown.copyTable") }) : null);
      };
      return h("div", { key, class: "table-wrap" },
        h("div", { class: "table-scroll" },
          h("table", null,
            h("thead", null, h("tr", null, b.head.map((tokens, j) => cell(tokens, j, true)))),
            h("tbody", null, b.rows.map((row, i) =>
              h("tr", { key: i }, row.map((tokens, j) => cell(tokens, j, false))))))));
    }
    default:
      return null;
  }
}

function blocks(list, motion) {
  return list.map((block, i) => renderBlock(block, i, motion));
}

export function Markdown({ text, streaming = false }) {
  const lang = useLang();
  const previous = useRef(null);
  const view = useMemo(() => {
    const old = previous.current;
    if (!streaming) {
      // Keep the existing text nodes on a same-text completion; removing the
      // streaming class ends the reveal without replaying it or losing selection.
      const nodes = old?.lang === lang && old.text === text ? old.nodes : blocks(parseMarkdown(text));
      return { node: h("div", { class: "md" }, nodes), cache: null };
    }
    const parsed = updateMarkdownStream(old?.parsed, text);
    const reveal = parsed !== old?.parsed && parsed.appended > 0 && parsed.appended <= MAX_REVEAL_APPEND
      && !document.hidden && !reducedMotion();
    const nodes = parsed.blocks.map((block, i) => old?.lang === lang && old.parsed.blocks[i] === block
      ? old.nodes[i] : renderBlock(block, i, { reveal, fresh: i >= parsed.freshFrom }));
    return { node: h("div", { class: "md md-streaming" }, nodes), cache: { lang, text, parsed, nodes } };
  }, [streaming, text, lang]);
  useLayoutEffect(() => { previous.current = view.cache; }, [view]);
  return view.node;
}

export function Linkified({ text }) {
  return inline(linkify(text));
}
