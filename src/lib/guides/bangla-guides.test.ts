// @vitest-environment node
// @native-canvas
/**
 * The English-language Bangla guides (audit search-demand#10, 2026-11-29).
 *
 * "translate pdf english to bangla", "bangla to english" and "pdf to text
 * bangla" had no page of their own: the general translate guide named no
 * Bengali term, and the only Bangla guide was PDF to Word. Two guides answer
 * them, in English only (owner decision 2026-11-01: no Bangla site version).
 *
 * Each fact the guides state is held to the constant the tool runs on,
 * through `bangla-facts.ts` (which throws while the catalogue is built if a
 * fact stops being true); here the guides' text is checked to state those
 * facts and nothing that contradicts them, with positive controls that
 * recompute each fact with Bengali removed.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { OCR_OUTPUT_MODES } from "@/lib/jobs/ocr";
import { extractPdfText } from "@/lib/pdf/text";
import { withoutUnmappedGlyphs } from "@/lib/pdf/text-unmapped";
import printedLines from "@/tests/fixtures/bangla-text/lines.json";
import {
  TRANSLATE_OCR_SCOPE,
  TRANSLATE_SCAN_ROUTE,
} from "@/lib/jobs/translate-ocr";
import {
  TRANSLATE_LANGUAGES,
  TRANSLATE_PDF_CI_REQUIRED,
} from "@/lib/jobs/translate-pdf";
import { getToolBySlug } from "@/lib/tools";
import { modeUploadsFiles } from "@/lib/tools/processing-split";
import {
  BENGALI,
  bengaliScanPack,
  pairGetsReflowedPdf,
  translatePairNames,
} from "./bangla-facts";
import { guides } from "./catalog";

const TRANSLATE = "how-to-translate-a-pdf-from-english-to-bangla";
const EXTRACT = "how-to-extract-text-from-a-bangla-pdf";
const SUFFIX = " — pdf.xyz";

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object")
    return Object.values(value).flatMap(strings);
  return [];
}
const guide = (slug: string) => guides.find((g) => g.slug === slug);
const textOf = (slug: string) => strings(guide(slug) ?? null).join("\n");
const BENGALI_SCRIPT = /[ঀ-৿]/;

describe("the Bangla guides exist and are English pages", () => {
  it.each([TRANSLATE, EXTRACT])(
    "%s is a guide with a title that fits",
    (slug) => {
      const g = guide(slug);
      expect(g).toBeDefined();
      expect((g!.title + SUFFIX).length).toBeLessThanOrEqual(65);
      expect(g!.title).toMatch(/Bangla/);
    },
  );

  it("positive control: Bengali script is caught", () => {
    expect(BENGALI_SCRIPT.test("বাংলা pdf")).toBe(true);
    expect(BENGALI_SCRIPT.test("Bangla PDF")).toBe(false);
  });

  it.each([TRANSLATE, EXTRACT])(
    "%s has no Bengali script in any field",
    (slug) => {
      const text = textOf(slug);
      // Health: the text is real, not an empty walk.
      expect(text.length).toBeGreaterThan(2_000);
      expect(text.match(new RegExp(BENGALI_SCRIPT.source, "g")) ?? []).toEqual(
        [],
      );
    },
  );
});

describe("the translate guide states what Translate PDF does with Bangla", () => {
  const g = guide(TRANSLATE);
  const text = textOf(TRANSLATE);
  const { bengali, english } = translatePairNames();

  it("is about Translate PDF and answers both directions' searches", () => {
    expect(g?.tools[0]).toBe("translate-pdf");
    expect(g?.keywords).toEqual(
      expect.arrayContaining([
        "translate pdf english to bangla",
        "translate pdf bangla to english",
      ]),
    );
    expect(text).toContain(`choose ${bengali}`);
    expect(text).toContain(`choose ${english}`);
  });

  it("states the scan route and the mixed-document rule in the tool's own words", () => {
    expect(text).toContain(TRANSLATE_SCAN_ROUTE);
    expect(text).toContain(TRANSLATE_OCR_SCOPE);
    expect(text).toContain(bengaliScanPack().label);
  });

  it("says a reflowed PDF comes for both languages only while CI proves both, and names the panel as the authority", () => {
    expect(pairGetsReflowedPdf()).toBe(true);
    expect(text).toMatch(/reflowed PDF/);
    expect(text).toMatch(/“You get” line/);
    // Positive control: without Bengali in the proven set the fact is false.
    expect(
      pairGetsReflowedPdf(
        TRANSLATE_PDF_CI_REQUIRED.filter((c) => c !== BENGALI),
      ),
    ).toBe(false);
  });

  it("never claims the translation keeps the original layout", () => {
    expect(text).not.toMatch(/keeps? (the )?(original )?layout/i);
    expect(text).toMatch(/not the original/i);
  });
});

describe("the extract-text guide states what each tool does with Bangla", () => {
  const g = guide(EXTRACT);
  const text = textOf(EXTRACT);
  const textMode = OCR_OUTPUT_MODES.find((m) => m.id === "text")!.label;

  it("leads with PDF to Text, which runs in the browser, and says so", () => {
    expect(g?.tools[0]).toBe("pdf-to-text");
    const tool = getToolBySlug("pdf-to-text");
    expect(tool && modeUploadsFiles(tool.processing)).toBe(false);
    expect(text).toMatch(/stays on your device/);
    expect(g?.keywords).toEqual(expect.arrayContaining(["pdf to text bangla"]));
  });

  it("sends scans to OCR PDF with the Bengali pack and the text output, and says it uploads", () => {
    expect(text).toContain(bengaliScanPack().label);
    expect(text).toContain(textMode);
    expect(text).toMatch(/runs on our secure server/);
  });

  it("names the old non-Unicode fonts and does not promise to convert them", () => {
    expect(text).toMatch(/SutonnyMJ/);
    expect(text).not.toMatch(/converts? (it|them|the text) (in)?to Unicode/i);
  });
});

/**
 * Review of audit search-demand#10 (2026-11-29): the guide told anyone whose
 * Bangla could be selected to use PDF to Text, which "saves it as a UTF-8
 * .txt file, so Bangla comes through as Bangla". A reviewer printed three
 * lines of Unicode Bangla with Chromium and ran them through the page: 0 of
 * 3 lines came back right in either font (vowel signs in drawn order, a NUL
 * for each joined letter). The constants the guide was checked against were
 * all true; nobody had run a Bangla PDF through the tool it recommends.
 *
 * So this runs one, through the extractor PDF to Text ships, and holds the
 * copy to the result in BOTH directions: while the printed lines do not come
 * back, the guide must say so and point to the picture route, and must not
 * promise Bangla comes through; the day they do come back, this goes red so
 * the warning is not left standing on a tool that was fixed.
 */
describe("the extract-text guide says what PDF to Text really gives for Bangla", () => {
  const FIXTURE = path.resolve(
    "src/tests/fixtures/bangla-text/chromium-noto-bengali.pdf",
  );
  const PROMISE = /comes? through as Bangla|Bangla comes through/i;
  const legacyReader = () => import("pdfjs-dist/legacy/build/pdf.mjs");
  const g = guide(EXTRACT);
  const typed = strings(
    g?.sections.find((s) => s.id === "typed-bangla") ?? null,
  ).join("\n");
  const steps = strings(g?.steps ?? null).join("\n");

  async function linesBack(): Promise<boolean[]> {
    const got = await extractPdfText(
      new Uint8Array(readFileSync(FIXTURE)),
      legacyReader,
    );
    // Health: the fixture is a typed PDF, not a scan, so a miss below is
    // the text coming back wrong and not "no text".
    expect(got.hasText).toBe(true);
    const flat = withoutUnmappedGlyphs(got).text.normalize("NFC");
    return printedLines.map((l) => flat.includes(l.normalize("NFC")));
  }

  it("health: three printed lines, each with Bengali script, and the sections read", () => {
    expect(printedLines).toHaveLength(3);
    for (const l of printedLines) expect(BENGALI_SCRIPT.test(l)).toBe(true);
    expect(typed.length).toBeGreaterThan(300);
    expect(steps.length).toBeGreaterThan(300);
  });

  it("positive control: the sentence the guide carried until the review is caught", () => {
    expect(
      "PDF to Text takes out the text the PDF stores, in your browser, and saves it as a UTF-8 .txt file, so Bangla comes through as Bangla.",
    ).toMatch(PROMISE);
  });

  it("while PDF to Text gets the printed Bangla wrong, the guide says so, points to the picture route, and promises nothing", async () => {
    const back = await linesBack();
    // The exit condition is the PROPERTY: every printed line comes back.
    expect(
      back.every(Boolean),
      "PDF to Text now returns the printed Bangla: rewrite the guide's warning (typed-bangla section, step 2, intro) and this test",
    ).toBe(false);
    expect(textOf(EXTRACT)).not.toMatch(PROMISE);
    for (const part of [typed, steps]) {
      expect(part).toMatch(/wrong order/);
      expect(part).toMatch(/missing/);
      expect(part).toMatch(/pictures?/);
    }
    expect(g?.intro.join("\n")).toMatch(/wrong order/);
    expect(g?.description).not.toMatch(/when the words are selectable/);
  }, 30_000);
});

describe("bangla-facts: each fact throws or turns false when its source drops Bengali", () => {
  it("health: the real sources hold Bengali", () => {
    expect(TRANSLATE_LANGUAGES).toContain(BENGALI);
    expect(bengaliScanPack().code).toBe("ben");
  });

  it("positive controls", () => {
    expect(() =>
      translatePairNames(TRANSLATE_LANGUAGES.filter((c) => c !== BENGALI)),
    ).toThrow(/Bengali/);
    expect(() => bengaliScanPack(() => null)).toThrow(/Bengali/);
    expect(() => bengaliScanPack(undefined, [])).toThrow(/Bengali/);
  });
});
