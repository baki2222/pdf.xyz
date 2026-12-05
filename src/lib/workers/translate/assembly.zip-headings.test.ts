// @vitest-environment node
/**
 * Audit wave 2 translate-pdf#5 (2026-11-29): the ZIP's translation.md and
 * translation.txt carry a heading for each source page, as the PDF does.
 *
 * Until now the ZIP was one undivided stream: a reader checking a clause
 * against the original (which the tool page tells them to do) had to hunt
 * for it. The PDF already headed each page "Page N" where the model kept the
 * page markers, and a run of pages "Pages a–b" where it did not; the ZIP now
 * says the same thing from the same parts (`./assembly`, one assembly, two
 * renderers), so the two cannot disagree about which page a passage came
 * from.
 *
 * The headings are read back the way a reader meets them: as lines.
 */
import { describe, expect, it } from "vitest";
import {
  partsToMarkdown,
  partsToZipText,
  type TranslationPart,
} from "./assembly";
import { pageRangeLabel } from "./typeset";

const body = (
  pages: number[],
  text: string,
  chosen: TranslationPart["chosen"] = null,
): TranslationPart => ({ kind: "body", pages, text, chosen });

const lines = (s: string) => s.split("\n");

describe("partsToZipText: a heading above every body, from its own pages", () => {
  const perPage = [
    body([1], "Alpha one."),
    body([2], "Bravo two."),
    body([3], "Charlie three."),
  ];

  it("translation.md: a Markdown heading per page, in page order, each above its own text", () => {
    const md = partsToZipText(perPage, "md");
    const l = lines(md);
    const at = (s: string) => l.indexOf(s);
    expect(at("## Page 1")).toBeGreaterThanOrEqual(0);
    expect(at("## Page 1")).toBeLessThan(at("Alpha one."));
    expect(at("Alpha one.")).toBeLessThan(at("## Page 2"));
    expect(at("## Page 2")).toBeLessThan(at("Bravo two."));
    expect(at("Bravo two.")).toBeLessThan(at("## Page 3"));
    expect(at("## Page 3")).toBeLessThan(at("Charlie three."));
  });

  it("translation.txt: the same headings as plain lines, worded as the PDF's", () => {
    const txt = partsToZipText(perPage, "txt");
    for (const n of [1, 2, 3])
      expect(lines(txt)).toContain(pageRangeLabel([n], null));
    expect(txt).not.toContain("#");
  });

  it("a run of pages the model did not mark keeps one range heading, as in the PDF", () => {
    const md = partsToZipText([body([4, 5, 6], "Several pages.")], "md");
    expect(lines(md)[0]).toBe(`## ${pageRangeLabel([4, 5, 6], null)}`);
    expect(md).toContain("Pages 4–6");
  });

  it("under a page selection the heading names only chosen pages", () => {
    const chosen = [
      [2, 2],
      [4, 4],
    ] as const;
    const txt = partsToZipText([body([2, 4], "Chosen.", chosen)], "txt");
    expect(lines(txt)[0]).toBe("Pages 2, 4");
  });

  it("a gap keeps its own notice and gets no heading; a document with no page plan gets none", () => {
    const gap: TranslationPart = {
      kind: "gap",
      reason: "interrupted",
      pages: [2],
      chosen: null,
    };
    const md = partsToZipText(
      [body([1], "One."), gap, body([3], "Three.")],
      "md",
    );
    expect(lines(md).filter((l) => l.startsWith("## "))).toEqual([
      "## Page 1",
      "## Page 3",
    ]);
    expect(md).toContain("could not be translated");
    expect(partsToZipText([body([], "Whole.")], "md")).toBe("Whole.");
  });

  it("positive control: the headless renderer (the ZIP before this change) carries none of them", () => {
    const old = partsToMarkdown(perPage);
    expect(lines(old).filter((l) => /^(?:## )?Pages? \d/.test(l))).toEqual([]);
  });
});
