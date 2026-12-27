import { describe, expect, it } from "vitest";
// @ts-expect-error Native browser module.
import { parseMarkdown, updateMarkdownStream } from "../ui/lib/markdown.js";

const fixtures = [
  "首段立即显示。\n\n# Mixed 中文 and English\n\n**bold** then *italic*, `code`, [link](https://example.com) and 👩‍🔬.\n\nEnd.",
  "Before\n\n| 标题 | Count |\n| :--- | ---: |\n| data | 5 |\n| x | y |\n\nAfter\n\nNext",
  "Before\n\n- One\n\n- Two\n  - Nested\n\n  - Nested again\n\n- Three\n   more text\n\n> quote\n> with two lines\n\nEnd",
  "Before\n\n```js\nconst a = 1;\n\n// A blank line in a fence\n``` \n\nAfter.\n\n~~~ts\nlet a: number\n~~~\n\nEnd",
  "Before\n\n$$\nx^2\n\n+ y^2\n\n= z^2\n$$\n\nAnd \\(a+b\\) here.\n\n\\[q = 5\\]\n\nAfter",
  "Before\r\n\r\n$$\r\nnot yet closed\r\n\r\n- item\r\n\r\n# heading\r\n\r\n$$more\r\n\r\n```\r\nNew block",
];

describe("incremental Markdown for live replies", () => {
  it.each(fixtures.map((source, index) => ({ source, index })))("matches the full document at every UTF-16 cut: $index", ({ source }) => {
    let state;
    for (let i = 0; i <= source.length; i++) {
      const text = source.slice(0, i);
      state = updateMarkdownStream(state, text);
      expect(state.blocks, `prefix ending at ${i}`).toEqual(parseMarkdown(text));
    }
  });

  it("reuses parsed history, and fully reconciles an authoritative correction", () => {
    const prefix = Array.from({ length: 180 }, (_, i) => `## Result ${i}\nSentence with **emphasis**.\n\n`).join("");
    const first = updateMarkdownStream(undefined, prefix + "Last line");
    const next = updateMarkdownStream(first, prefix + "Last line updates\n\nNext sentence.");
    expect(first.stableCount).toBeGreaterThan(350);
    for (let i = 0; i < first.stableCount; i++) expect(next.blocks[i]).toBe(first.blocks[i]);
    expect(next.freshFrom).toBe(next.blocks.length - 1);
    expect(updateMarkdownStream(next, next.source)).toBe(next);
    const corrected = updateMarkdownStream(next, "Shorter final $x^2$.");
    expect(corrected).toMatchObject({ appended: 0, freshFrom: Infinity, blocks: parseMarkdown(corrected.source) });
    const caughtUp = updateMarkdownStream(corrected, corrected.source + "\n\n" + prefix);
    expect(caughtUp.blocks).toEqual(parseMarkdown(caughtUp.source));
  });
});
