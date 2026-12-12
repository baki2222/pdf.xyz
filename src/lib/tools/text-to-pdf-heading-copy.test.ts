/**
 * Text to PDF's page, as served, about the Heading box and its switch —
 * review of audit text-to-pdf#6, 2026-12-06 (finding 4).
 *
 * The box and "Show heading on pages" exist only in the single-file editor:
 * a batch of two or more files, and "One combined PDF", head every file with
 * its own name and cannot hide it. The page said "unless you type another in
 * the Heading box or turn off Show heading on pages" with no such limit, and
 * its first paragraph still said every page carries the file's name, as if
 * nothing could change it.
 *
 * Subjects are DISCOVERED from the served text (`renderToolPages`): every
 * sentence that names either control. Each must say it is for one file.
 */
import { beforeAll, describe, expect, it } from "vitest";
import {
  TEXT_HEADING_LABEL,
  TEXT_SHOW_HEADING_LABEL,
} from "@/components/tools/runner/text-heading-copy";
import { guides } from "@/lib/guides/catalog";
import {
  renderToolPages,
  type RenderedToolPage,
} from "@/tests/rendered-tool-pages";

let page: RenderedToolPage;
beforeAll(() => {
  const found = renderToolPages().get("text-to-pdf");
  if (!found) throw new Error("text-to-pdf: not rendered");
  page = found;
}, 180_000);

const sentences = (text: string) =>
  text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);

function allSentences(): string[] {
  return [
    ...page.blockText.split("\n"),
    ...page.faq.flatMap((f) => [f.question, f.answer]),
    ...page.howTo,
  ].flatMap(sentences);
}

const NAMES_CONTROL = new RegExp(
  `${TEXT_HEADING_LABEL} box|${TEXT_SHOW_HEADING_LABEL}`,
);
const ONE_FILE = /\b(?:one|a single) (?:text )?file\b|\bon its own\b/i;

describe("Text to PDF, as served: the heading controls are for one file", () => {
  it("finds the sentences that name the controls (health: not an empty set)", () => {
    // The intro, a use, a step and the page-setup FAQ each name them; the
    // panel's own label is not a sentence.
    const named = allSentences().filter(
      (s) => NAMES_CONTROL.test(s) && s.length > 40,
    );
    expect(named.length).toBeGreaterThanOrEqual(4);
  });

  it("positive control: the sentence that shipped is caught", () => {
    const shipped =
      "Every page is headed with the file's name unless you change it: type the title reviewers should see in the Heading box, or turn off Show heading on pages for bare pages.";
    expect(NAMES_CONTROL.test(shipped)).toBe(true);
    expect(ONE_FILE.test(shipped)).toBe(false);
  });

  it("every sentence that offers a control limits it to one file", () => {
    const unlimited = allSentences()
      .filter((s) => NAMES_CONTROL.test(s) && s.length > 40)
      .filter((s) => !ONE_FILE.test(s));
    expect(unlimited).toEqual([]);
  });

  it("so does every guide sentence that offers one", () => {
    const strings = (value: unknown): string[] =>
      typeof value === "string"
        ? [value]
        : Array.isArray(value)
          ? value.flatMap(strings)
          : value && typeof value === "object"
            ? Object.values(value).flatMap(strings)
            : [];
    const named = guides
      .flatMap((g) => strings(g))
      .flatMap(sentences)
      .filter((s) => NAMES_CONTROL.test(s) && s.length > 40);
    // Health: the text guide names them in its intro, a step and its FAQ.
    expect(named.length).toBeGreaterThanOrEqual(3);
    expect(named.filter((s) => !ONE_FILE.test(s))).toEqual([]);
  });

  it("the combined-PDF answer says each file's heading is its name, and cannot be hidden", () => {
    const entry = page.faq.find((f) =>
      /several text files into one PDF/i.test(f.question),
    );
    expect(entry, "the combined-PDF question").toBeDefined();
    expect(entry!.answer).toMatch(/own name as the heading/);
    expect(entry!.answer).toMatch(/cannot be (?:changed|hidden)/);
  });
});
