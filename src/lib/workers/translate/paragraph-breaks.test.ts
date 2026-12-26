// @vitest-environment node
/**
 * A paragraph of the page is a paragraph of the translation, through the real
 * engine and the real typesetter with a model that returns what it was sent.
 *
 * A page sent as flow (`./reading-order`) holds one paragraph per line. The
 * PDF and `translation.md` are Markdown, where a single line break is only a
 * space, so until 2026-12-27 a whole page came back as ONE paragraph.
 */
import JSZip from "jszip";
import * as viewer from "prettier/plugins/markdown";
import { describe, expect, it, vi } from "vitest";
import type { TranslateLanguage } from "@/lib/jobs/translate-pdf";
import { capturedPage, capturedPages } from "@/tests/captured-pages";
import type { AiProvider } from "../ai/provider";
import { flowPageText, flowText } from "../pdf-text/flow";
import { runTranslate } from "./engine";
import { readPageMarkers } from "./page-map";
import { breakParagraphs as breakReply, sentAsFlow } from "./paragraph-breaks";
import {
  composeReadingOrderExtractor,
  type TranslateExtractor,
} from "./reading-order";
import { delimitedSegment } from "./reading-order-capability";
import { translationHtml, type TypesetInput } from "./typeset";

/** A reply to a page that held none of Markdown's signs, unless one is given. */
const breakParagraphs = (reply: string, sent = "") => breakReply(reply, sent);

const LIVE = capturedPages().live;
const NAMES = Object.keys(LIVE);

const pageFlow = (name: string) =>
  flowText(capturedPage(LIVE[name]!)).pages[0]!;

/** `flowing` pages carry flow; the rest are read, and sent, as `-layout`. */
function extractor(
  pages: readonly { text: string; flowing?: boolean }[],
): TranslateExtractor {
  const texts = pages.map((p) =>
    p.flowing === false ? p.text : p.text.split("\n").join("\n\n"),
  );
  return composeReadingOrderExtractor(
    async () => ({
      pageCount: pages.length,
      pages: texts.map((text, i) => ({
        pageNumber: i + 1,
        text,
        characterCount: text.length,
      })),
      text: texts.join("\n\n"),
      characterCount: texts.join("\n\n").length,
      hasText: true,
    }),
    async () => ({
      pageCount: pages.length,
      pages: pages.map((p, i) => ({
        pageNumber: i + 1,
        // A page read as -layout only: a word flow lost fails the ink gate.
        paragraphs:
          p.flowing === false
            ? [["lost"]]
            : p.text.split("\n").map((line) => line.split("\t")),
        boxes: [],
        pieces: [],
      })),
    }),
  );
}

async function translate(
  extract: TranslateExtractor,
  reply: (sent: string) => string = (sent) => sent,
  targetLanguage: TranslateLanguage = "es",
) {
  const sent: string[] = [];
  let printed: TypesetInput | undefined;
  const provider: AiProvider = {
    id: "anthropic",
    model: "echo",
    async complete(request) {
      const segment = delimitedSegment(request)!;
      sent.push(segment);
      return { ok: true, text: reply(segment), model: "echo" };
    },
  };
  const run = await runTranslate(
    new Uint8Array([1]),
    { targetLanguage, sourceLanguage: "auto" },
    {
      extract,
      provider,
      now: () => "2026-12-27T00:00:00.000Z",
      pdf: {
        languages: async () => new Set([targetLanguage]),
        render: async ({ input }) => {
          printed = input;
          return { ok: false, reason: "render_failed" };
        },
      },
    },
  );
  if (!run.ok) throw new Error(run.message);
  const zip = await JSZip.loadAsync(run.output);
  const read = (name: string) => zip.file(name)!.async("string");
  return {
    sent,
    readingOrder: run.meta.readingOrder,
    html: translationHtml(printed!),
    bodies: printed!.parts.flatMap((p) => (p.kind === "body" ? [p.text] : [])),
    md: await read("translation.md"),
    txt: await read("translation.txt"),
  };
}

const words = (s: string) => s.replace(/\s+/gu, " ").trim();
const unescape = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

/** What stands on lines of its own in the printed page, as words. */
function printedLines(html: string): string[] {
  const body = html.slice(html.indexOf("<section>"));
  return [...body.matchAll(/<(p|h[3-6]|pre|blockquote)\b[^>]*>(.*?)<\/\1>/gs)]
    .flatMap((m) => m[2]!.split("<br>"))
    .map((s) =>
      words(unescape(s.replace(/<span class="mk">(.*?)<\/span>/g, "$1 "))),
    )
    .filter(Boolean);
}

describe("a page sent as flow, echoed", () => {
  it("health: the captured pages are there and hold many paragraphs", () => {
    expect(NAMES.length).toBeGreaterThanOrEqual(28);
    const lines = NAMES.flatMap((n) => flowPageText(pageFlow(n)).split("\n"));
    expect(lines.length).toBeGreaterThan(5 * NAMES.length);
  });

  it.each(NAMES)("%s prints every paragraph on its own", async (name) => {
    const text = flowPageText(pageFlow(name));
    const { sent, html, md, txt, readingOrder } = await translate(
      extractor([{ text }]),
    );
    expect(readingOrder?.flowPages).toBe(1);
    expect(sent).toEqual([text]);
    const lines = text.split("\n").map(words);
    expect(printedLines(html)).toEqual(lines);
    // The ZIP's copies: each paragraph on a line of its own, nothing lost.
    for (const file of [md, txt]) {
      const own = new Set(file.split("\n").map(words));
      expect(lines.filter((line) => !own.has(line))).toEqual([]);
    }
  });
});

// `readPageMarkers` is what cuts a marked reply; the engine tests below lean
// on it verifying an echoed one.
it("health: an echoed marker verifies", () => {
  expect(readPageMarkers("a\n\n<<<PDFXYZ_PAGE_2>>>\n\nb", [1, 2]).verdict).toBe(
    "verified",
  );
});

const ONE = "First paragraph.\nSecond paragraph.";

describe("which pages: how the page was SENT decides", () => {
  it("a -layout page's line breaks are wrapped lines and stay as they are", async () => {
    const { readingOrder, bodies } = await translate(
      extractor([{ text: ONE, flowing: false }]),
    );
    expect(readingOrder?.fellBack.ink).toBe(1);
    expect(bodies).toEqual([ONE]);
  });

  it("a call whose markers verified is judged page by page", async () => {
    const { bodies } = await translate(
      extractor([{ text: ONE }, { text: ONE, flowing: false }, { text: ONE }]),
    );
    const apart = "First paragraph.\n\nSecond paragraph.";
    expect(bodies).toEqual([apart, ONE, apart]);
  });

  const unmarked = (sent: string) =>
    sent
      .split("\n")
      .filter((line) => !line.startsWith("<<<"))
      .join("\n");

  it("a call that lost its markers: only when every page of it was flow", async () => {
    const flow = await translate(
      extractor([{ text: ONE }, { text: ONE }]),
      unmarked,
    );
    expect(flow.bodies).toHaveLength(1);
    expect(flow.bodies[0]).not.toMatch(/\S\n\S/);

    const mixed = await translate(
      extractor([{ text: ONE }, { text: ONE, flowing: false }]),
      unmarked,
    );
    expect(mixed.bodies).toHaveLength(1);
    expect(mixed.bodies[0]!.match(/\S\n\S/g)).toHaveLength(2);
  });

  it("the page's own signs are read from the text that was sent, without our marker lines", async () => {
    // The model puts a verse in italics; the page holds no such sign.
    const italics = (sent: string) =>
      sent.replace(/First paragraph\.\n(.*)/, "_First paragraph.\n$1_");
    const verse = "_First paragraph.  \nSecond paragraph._";
    const marked = await translate(
      extractor([{ text: ONE }, { text: ONE }]),
      italics,
    );
    expect(marked.sent[0]).toContain("_");
    expect(marked.bodies[0]).toBe(verse);
    const single = await translate(extractor([{ text: ONE }]), italics);
    expect(single.bodies).toEqual([verse]);

    // A form's asterisks are the page's: every one of them is still there.
    const form = "*Required field\nName*";
    const apart = "*Required field\n\nName*";
    const one = await translate(extractor([{ text: form }]));
    expect(one.bodies).toEqual([apart]);
    const two = await translate(extractor([{ text: form }, { text: ONE }]));
    expect(two.bodies[0]).toBe(apart);
  });

  it("no pages is not 'all of them'", () => {
    expect(sentAsFlow(new Map(), [])).toBe(false);
    expect(sentAsFlow(new Map([[1, "flow"]]), [1])).toBe(true);
    expect(sentAsFlow(new Map([[1, "flow"]]), [1, 2])).toBe(false);
  });
});

/** Replies a model may give, each with what it must become. */
const REPLIES: Record<string, [reply: string, want: string]> = {
  "a reply already in paragraphs": ["a\n\nb\n\nc", "a\n\nb\n\nc"],
  "single breaks beside blank lines": ["T\n\na\nb", "T\n\na\n\nb"],
  "a heading over text": ["# T\na\nb", "# T\n\na\n\nb"],
  "a heading underlined": ["a\nT\n===\nb", "a\n\nT\n===\n\nb"],
  "a table": [
    "a\n| x | y |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\nb\nc",
    "a\n\n| x | y |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n\nb\n\nc",
  ],
  "a table without outer bars": [
    "x | y\n--- | ---\n1 | 2\nb",
    "x | y\n--- | ---\n1 | 2\n\nb",
  ],
  "a bar in running text": ["a | b\nc | d", "a | b\n\nc | d"],
  "a list between paragraphs": [
    "a\n- x\n- y\n  - z\n  more of z\nb",
    "a\n\n- x\n- y\n  - z\n  more of z\n\nb",
  ],
  "numbered clauses": [
    "1. x\nbody\n2. y\nbody",
    "1. x\n\nbody\n\n2. y\n\nbody",
  ],
  "a quote": ["a\n> x\n> y\nb", "a\n\n> x\n> y\n\nb"],
  "a code fence": [
    "a\n```js\nx\n  y\n\nz\n```\nb\nc",
    "a\n\n```js\nx\n  y\n\nz\n```\n\nb\n\nc",
  ],
  "a fence that never closes": ["a\n~~~\nx\ny", "a\n\n~~~\nx\ny"],
  "indented code": ["a\n\n    x\n    y\nb", "a\n\n    x\n    y\n\nb"],
  "a rule": ["a\n***\nb", "a\n\n***\n\nb"],
  "the model's own line break": ["a  \nb\\\nc\nd", "a  \nb\\\nc\n\nd"],
  "bold over two lines": ["**a\nb**\nc", "**a  \nb**\n\nc"],
  "an indented line": ["a\n\tb\n      c", "a\n\nb\n\nc"],
  "a numbered web address": [
    "Sources\n[1]: https://a.example\n[2]: https://b.example\nend",
    "Sources  \n[1]: https://a.example  \n[2]: https://b.example\n\nend",
  ],
  "a footnote": ["a\n[^1]: note\nb", "a  \n[^1]: note\n\nb"],
  "italics over two lines": ["*a\nb*\nc", "*a  \nb*\n\nc"],
  "underscores over two lines": ["__a\nb__\n_c\nd_", "__a  \nb__\n\n_c  \nd_"],
  "struck-through text over two lines": ["~~a\nb~~\nc", "~~a  \nb~~\n\nc"],
  "code over two lines": ["`a\nb`\nc", "`a  \nb`\n\nc"],
  "a link over two lines": [
    "[a\nb](https://x.example)\nc",
    "[a  \nb](https://x.example)\n\nc",
  ],
  "stars that close nothing": [
    "2 ** 3\n4 ** 5\na* b",
    "2 ** 3\n\n4 ** 5\n\na* b",
  ],
  "bold cut by a blank line": ["**a\n\nb**\nc", "**a\n\nb**\n\nc"],
  "bold in an underlined heading": ["**a\nb**\n===", "**a  \nb**\n==="],
  "rows of cells": ["a\nx\t1\ny\t2\nb", "a\n\nx\t1  \ny\t2\n\nb"],
  "clauses beside their numbers": [
    `1.1\t${"word ".repeat(20)}end\n1.2\tb`,
    `1.1\t${"word ".repeat(20)}end\n\n1.2\tb`,
  ],
  "dates under a line of text": [
    "am\n3. Mai\n15. Juni\nb",
    "am  \n3. Mai  \n15. Juni\n\nb",
  ],
  "dates with a blank line between": [
    "am\n3. Mai\n\n15. Juni",
    "am  \n3. Mai\n\n15. Juni",
  ],
  "a date after an item of two lines": [
    "am\n3. Mai\n  more\n15. Juni",
    "am  \n3. Mai\n  more  \n15. Juni",
  ],
  "another sign begins another list": [
    "a\n3. x\n9) y\n10) z",
    "a\n\n3. x\n9) y\n10) z",
  ],
  "dates under a heading are a list anyway": [
    "# T\n3. a\n5. b",
    "# T\n\n3. a\n5. b",
  ],
  "a list from 1 is a list anyway": ["a\n1. x\n5. y", "a\n\n1. x\n5. y"],
  "a list indented by four": ["a\n    - x\n    - y", "a\n    - x\n    - y"],
  "a fence holding the other fence": [
    "~~~\na\n```\nb\n~~~\nc\nd",
    "~~~\na\n```\nb\n~~~\n\nc\n\nd",
  ],
  "a footnote of two lines": [
    "a\n\n[^1]: note\n  more\nb\nc",
    "a\n\n[^1]: note\n  more\n\nb\n\nc",
  ],
  "Windows line ends": ["a\r\nb\r\n\r\nc", "a\n\nb\n\nc"],
};

const ink = (s: string) => s.replace(/\s+/gu, "");
const html = (text: string) =>
  translationHtml({
    parts: [{ kind: "body", pages: [1], text, chosen: null }],
    target: "en",
    sourceName: "x",
  });

describe("the Markdown a model wrote keeps working", () => {
  it.each(Object.entries(REPLIES))("%s", (_name, [reply, want]) => {
    expect(breakParagraphs(reply)).toBe(want);
    // Whitespace only, and a second pass changes nothing.
    expect(ink(want)).toBe(ink(reply));
    expect(breakParagraphs(want)).toBe(want);
  });

  it("a sign the page itself holds is text, not the model's Markdown", () => {
    const form = "*Required\nName*\nEmail*";
    // The form's own asterisks: read as italics they would be gone.
    expect(breakParagraphs(form, form)).toBe("*Required\n\nName*\n\nEmail*");
    expect(breakParagraphs(form)).toBe("*Required  \nName*\n\nEmail*");
    // A page's single star says nothing about bold the model wrote.
    expect(breakParagraphs("**a\nb**", "a*\nb")).toBe("**a  \nb**");
    expect(breakParagraphs("[a\nb](https://x.example)", "[1] a")).toContain(
      "a  \nb",
    );
  });

  it("a viewer numbers the lines as they are written", () => {
    interface Node {
      type: string;
      start?: number;
      children?: Node[];
    }
    // The numbers a Markdown viewer puts before the items of each list.
    const shown = (md: string): number[] => {
      const root = viewer.parsers.markdown.parse(md, {} as never) as Node;
      return (root.children ?? []).flatMap((node) =>
        node.type === "list"
          ? node.children!.map((_, i) => (node.start ?? 0) + i)
          : [],
      );
    };
    const written = (md: string) =>
      [...md.matchAll(/^(\d+)[.)] /gm)].map((m) => Number(m[1]));
    // Health: this viewer does count on, and reads a dated line as an item.
    expect(shown("3. Mai\n15. Juni")).toEqual([3, 4]);

    let lists = 0;
    for (const reply of [
      "am\n3. Mai 2024\n15. Juni 2024",
      "am\n3. Mai 2024\n\n15. Juni 2024",
      "am\n4. a\n5. b\n9. c\nText\n12. d\n13. e",
      "am\n4. a\n5) b\n7) c\n8. d",
      "am\n3. a\n  more\n4. b\n  more\nText",
    ]) {
      const after = breakParagraphs(reply);
      const numbers = shown(after);
      lists += numbers.length;
      // A list shows only numbers that are written, in their order.
      const left = written(after);
      for (const n of numbers) {
        const at = left.indexOf(n);
        expect(at, after).toBeGreaterThanOrEqual(0);
        left.splice(0, at + 1);
      }
    }
    expect(lists).toBeGreaterThan(4);
  });

  it("nothing a reply says is lost on the way to the page", () => {
    // Every pair of the replies above, so each kind of line meets each other.
    const all = Object.values(REPLIES).map(([reply]) => reply);
    const pageInk = (text: string) => ink(printedLines(html(text)).join(""));
    let compared = 0;
    for (const a of all)
      for (const b of all) {
        const joined = `${a}\n${b}`;
        const after = breakParagraphs(joined);
        expect(ink(after)).toBe(ink(joined));
        // A web address a blank line would hide is on the page both times.
        for (const address of joined.match(/https:\S+/g) ?? []) {
          if (!pageInk(joined).includes(address)) continue;
          expect(pageInk(after), joined).toContain(address);
          compared += 1;
        }
      }
    expect(compared).toBeGreaterThan(50);
  });
});

describe("a row's cells stand apart in the PDF", () => {
  const GAP = String.fromCharCode(0x2003).repeat(2);

  it("a tab between two words prints as a gap HTML does not close up", () => {
    expect(html("Deposit\t6000")).toContain(`<p>Deposit${GAP}6000</p>`);
    expect(html("**Total:**\t5\t\t6")).toContain(`<p>Total:${GAP}5${GAP}6</p>`);
  });

  it("a tab that is part of the Markdown is left to the parser", () => {
    expect(html("1.\tFirst")).toContain('<span class="mk">1.</span>First');
    expect(html("-\tFirst\t9")).toContain(`</span>First${GAP}9`);
    expect(html("```\na\tb\n```")).toContain("<pre>a    b</pre>");
    expect(html("|a\t|b|\n|---\t|---|\n|1|\t2|")).toContain("<td>2</td>");
    const bare = html("a\t| b\n---\t| ---\n1\t|\t2");
    expect(bare).toContain("<td>1</td><td>2</td>");
  });

  it("a line break after an empty last cell is still one", () => {
    expect(html("a\tb\t  \nc")).toContain(`<p>a${GAP}b<br>c</p>`);
  });

  it("a text that holds the stand-in itself keeps it", () => {
    const own = String.fromCharCode(0xfdd1);
    expect(html(`a${own}b\tc`)).toContain(`a${own}b`);
  });

  it("a very long run of tabs costs no more than its length", () => {
    // Counted, not timed: how much text the row's opening is read from.
    const read = vi.spyOn(String.prototype, "trim");
    let characters = 0;
    read.mockImplementation(function (this: string) {
      characters += this.length;
      return this.replace(/^\s+|\s+$/g, "");
    });
    const run = "\t".repeat(2000);
    try {
      html(`a\n\n${run}b`);
    } finally {
      read.mockRestore();
    }
    expect(characters).toBeGreaterThan(run.length);
    expect(characters).toBeLessThan(200 * run.length);
  });
});
