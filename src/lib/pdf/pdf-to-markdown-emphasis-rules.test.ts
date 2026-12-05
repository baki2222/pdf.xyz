// @vitest-environment node
/**
 * Review of lane w4 (2026-11-29), audit pdf-to-markdown#7, at the converter
 * (`extractedTextToMarkdown`) with lines laid out as the reader reports them:
 *
 *  - a LINK over a bold or italic word disappeared: the linker searched the
 *    block's text, which now carries the private-use emphasis marks, so the
 *    words were never found and the link count dropped with them;
 *  - a bold LABEL or NAME (an invoice's "Total due", a signature's "John
 *    Smith") became a heading: the rule asked only for a gap above and
 *    below. A bold line is a heading only when ordinary body text follows;
 *  - nothing checked that a wholly bold line with regular text right below
 *    it and no gap stays a paragraph (the gapBelow mutant survived).
 */
import { describe, expect, it } from "vitest";
import {
  extractedTextToMarkdown,
  type PdfToMarkdownInput,
  type MarkdownLink,
} from "./pdf-to-markdown";
import type { TextLine } from "./text";

const SIZE = 11;
const PITCH = 14;
const STYLES = {
  r: { bold: false, italic: false },
  b: { bold: true, italic: false },
  i: { bold: false, italic: true },
};

type Run = [string, "r" | "b" | "i"];

function line(y: number, runs: Run[]): TextLine {
  return {
    text: runs.map(([t]) => t).join(""),
    x: 72,
    y,
    size: SIZE,
    fontName: runs[0]![1],
    runs: runs.map(([text, fontName]) => ({ text, fontName })),
  };
}

function input(
  lines: TextLine[],
  links: MarkdownLink[] = [],
): PdfToMarkdownInput {
  const text = lines.map((l) => l.text).join("\n");
  return {
    pageCount: 1,
    text,
    characterCount: text.length,
    hasText: true,
    pages: [
      {
        pageNumber: 1,
        text,
        characterCount: text.length,
        lines,
        links,
        fontStyles: STYLES,
      },
    ],
  };
}

const convert = (lines: TextLine[], links: MarkdownLink[] = []) =>
  extractedTextToMarkdown(input(lines, links), { sourceName: "doc.pdf" });

/** A wrapped body paragraph, so the page has a pitch and a body size. */
function body(y: number): TextLine[] {
  return [
    line(y, [
      ["Interest is charged on any amount still unpaid after the", "r"],
    ]),
    line(y - PITCH, [
      ["date shown on the invoice, at the rate in the contract.", "r"],
    ]),
  ];
}

const link = (text: string, y: number): MarkdownLink => ({
  text,
  url: "https://example.com/terms",
  top: y + SIZE,
  bottom: y - 3,
});

describe("links survive bold and italic words inside them", () => {
  for (const [label, style] of [
    ["bold", "b"],
    ["italic", "i"],
  ] as const) {
    it(`a link over ${label === "italic" ? "an" : "a"} ${label} word keeps its address, and the count`, () => {
      const lines = [
        line(700, [
          ["Please read the ", "r"],
          ["Terms", style],
          [" page before you sign.", "r"],
        ]),
      ];
      const plain = convert(
        [line(700, [["Please read the Terms page before you sign.", "r"]])],
        [link("the Terms page", 700)],
      );
      // Control: in regular type the link is written.
      expect(plain.markdown).toContain(
        "Please read [the Terms page](https://example.com/terms) before you sign.",
      );
      const styled = convert(lines, [link("the Terms page", 700)]);
      const mark = style === "b" ? "**" : "*";
      expect(styled.markdown).toContain(
        `Please read [the ${mark}Terms${mark} page](https://example.com/terms) before you sign.`,
      );
      expect(styled.linkCount).toBe(plain.linkCount);
      expect(styled.linkCount).toBe(1);
    });
  }

  it("a bold run that starts inside the link and runs on past it stays balanced", () => {
    const { markdown, linkCount } = convert(
      [
        line(700, [
          ["Read the ", "r"],
          ["Terms page before", "b"],
          [" you sign.", "r"],
        ]),
      ],
      [link("the Terms page", 700)],
    );
    expect(linkCount).toBe(1);
    expect(markdown).toContain(
      "Read [the **Terms page**](https://example.com/terms) **before** you sign.",
    );
  });

  // Verify of lane w4: the MIRROR case. A bold run that starts BEFORE the
  // link was closed after the space in front of it, `**read **[`, and
  // CommonMark cannot close emphasis on a delimiter that follows a space,
  // so readers saw literal asterisks.
  it("a bold run that starts before the link closes before the space in front of it", () => {
    const { markdown, linkCount } = convert(
      [
        line(700, [
          ["Please ", "r"],
          ["read the Terms", "b"],
          [" page before you sign.", "r"],
        ]),
      ],
      [link("the Terms page", 700)],
    );
    expect(linkCount).toBe(1);
    expect(markdown).toContain(
      "Please **read** [**the Terms** page](https://example.com/terms) before you sign.",
    );
  });

  it("a wholly bold line with a link in the middle keeps every delimiter against a word", () => {
    const { markdown, linkCount } = convert(
      [
        ...body(720),
        line(720 - PITCH, [
          ["Please read the Terms page before you sign.", "b"],
        ]),
      ],
      [link("the Terms page", 720 - PITCH)],
    );
    expect(linkCount).toBe(1);
    expect(markdown).toContain(
      "**Please read** [**the Terms page**](https://example.com/terms) **before you sign.**",
    );
    // No closing delimiter after a space, no opening one before a space.
    expect(markdown).not.toMatch(/\S \*\*(?=[[\s]|$)/m);
    expect(markdown).not.toMatch(/(^|\s)\*\*\s/m);
    // Two links side by side in a bold line: the space between them was
    // already written after the first, so it is not taken again.
    const pair = convert(
      [line(700, [["Read Terms Privacy now.", "b"]])],
      [
        { ...link("Terms", 700), url: "https://example.com/t" },
        { ...link("Privacy", 700), url: "https://example.com/p" },
      ],
    );
    expect(pair.linkCount).toBe(2);
    expect(pair.markdown).toContain(
      "**Read** [**Terms**](https://example.com/t) [**Privacy**](https://example.com/p) **now.**",
    );
    // Positive control: both shapes do match the defect they name.
    expect("Please **read **[x](y)").toMatch(/\S \*\*(?=[[\s]|$)/m);
    expect("Please ** read**").toMatch(/(^|\s)\*\*\s/m);
  });
});

describe("a bold line is a heading only when body text follows it", () => {
  it("POSITIVE: a short bold line, a gap, then a paragraph of body text", () => {
    const { markdown } = convert([
      ...body(720),
      line(720 - PITCH * 3.2, [["Late Payment", "b"]]),
      ...body(720 - PITCH * 5.4),
    ]);
    expect(markdown).toMatch(/^## Late Payment$/m);
  });

  it("a bold label followed by a short value is not a heading (Total due)", () => {
    const { markdown } = convert([
      ...body(720),
      line(720 - PITCH * 3.2, [["Total due", "b"]]),
      line(720 - PITCH * 5.4, [["$1,250.00", "r"]]),
    ]);
    expect(markdown).not.toMatch(/^#+ Total due$/m);
    expect(markdown).toContain("**Total due**");
  });

  it("a bold name followed by short address lines is not a heading (John Smith)", () => {
    const { markdown } = convert([
      ...body(720),
      line(720 - PITCH * 3.2, [["John Smith", "b"]]),
      line(720 - PITCH * 5.4, [["12 High Street", "r"]]),
      line(720 - PITCH * 6.4, [["London", "r"]]),
    ]);
    expect(markdown).not.toMatch(/^#+ John Smith$/m);
    expect(markdown).toContain("**John Smith**");
  });

  it("a bold line last on the page, with nothing below, is not a heading", () => {
    const { markdown } = convert([
      ...body(720),
      line(720 - PITCH * 3.2, [["John Smith", "b"]]),
    ]);
    expect(markdown).not.toMatch(/^#+ John Smith$/m);
  });

  it("STANDING ALONE: a bold line with regular text right below and no gap stays a paragraph", () => {
    const { markdown } = convert([
      ...body(720),
      line(720 - PITCH * 3.2, [["Warning about deadlines", "b"]]),
      line(720 - PITCH * 4.2, [
        ["continues in regular type on this line and the next one.", "r"],
      ]),
    ]);
    expect(markdown).not.toMatch(/^#+ Warning about deadlines$/m);
    expect(markdown).toContain(
      "**Warning about deadlines** continues in regular type",
    );
  });
});
