// @vitest-environment node
/**
 * PDF to Text's page and guides, held to what the SERVED page can do with a
 * damaged file.
 *
 * Audit pdf-to-text#3 (lane w4, 2026-11-29) taught the reader to turn a page
 * that fails into a "--- Page N could not be read ---" line and keep the
 * rest, and the page and guide said so. The review drove the served page:
 * the only failure pdf.js raises for one page (getPage) is refused EARLIER,
 * when the file is opened and every page is walked ("This file couldn't be
 * read as a PDF"), and seven kinds of damage to a page's content made
 * getTextContent return empty text, never throw. So no file a reader can
 * drop reaches the marker; the code stays as a defence and the copy must not
 * promise it. If the loader ever lets such a file through, prove it in
 * e2e/pdf-to-text-options.spec.ts first, then lift this ban.
 *
 * House rule 1: the shipped sentences are the corpus, both directions.
 */
import { describe, expect, it } from "vitest";
import { getToolBySlug } from "@/lib/tools";
import { guides } from "@/lib/guides/catalog";
import {
  pageDescription,
  pageFaq,
  pageIntro,
  pageSteps,
  pageUseCases,
  stepText,
} from "./page-copy";

function served(): string[] {
  const tool = getToolBySlug("pdf-to-text")!;
  const guideText = guides
    .filter((g) => g.tools.includes("pdf-to-text"))
    .map((g) => JSON.stringify(g));
  return [
    tool.tagline,
    pageDescription(tool),
    ...pageIntro(tool),
    ...pageUseCases(tool).flatMap((u) => [u.title, u.body]),
    ...pageSteps(tool).map(stepText),
    ...pageFaq(tool).flatMap((f) => [f.question, f.answer]),
    ...guideText,
  ];
}

const SHIPPED = [
  "A page that cannot be read, in a damaged file, becomes a line saying so, and every other page is kept.",
  "A page that cannot be read in a damaged file becomes a line saying so, and the other pages are kept.",
];
const BANNED = [
  /\bpage that (?:cannot|can't|could not|couldn't) be read\b[^.]*\b(?:becomes|is marked|gets a line|a line saying)/i,
];

describe("pdf-to-text: no promise about unreadable pages the served page cannot keep", () => {
  it("the page and its guides are read (health)", () => {
    const text = served();
    expect(text.length).toBeGreaterThan(10);
    expect(text.join(" ")).toMatch(/Add a line before each page/);
    expect(guides.filter((g) => g.tools.includes("pdf-to-text")).length).toBe(
      GUIDE_COUNT,
    );
  });

  it("the banned shape and the shipped sentences catch each other (both directions)", () => {
    expect(SHIPPED.filter((s) => !BANNED.some((p) => p.test(s)))).toEqual([]);
    expect(
      BANNED.filter((p) => !SHIPPED.some((s) => p.test(s))).map(String),
    ).toEqual([]);
  });

  it("nothing served says a damaged page becomes a marker line", () => {
    const hits = served().filter((t) => BANNED.some((p) => p.test(t)));
    expect(hits).toEqual([]);
  });
});

/**
 * Guides naming the tool; a changed count means re-read this guard's set.
 * 4 -> 5 on 2026-12-05: #419 added how-to-extract-text-from-a-bangla-pdf;
 * read at the merge, it makes no promise about unreadable pages.
 */
const GUIDE_COUNT = 5;
