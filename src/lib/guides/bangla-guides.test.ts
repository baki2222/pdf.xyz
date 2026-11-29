// @vitest-environment node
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
import { describe, expect, it } from "vitest";
import { OCR_OUTPUT_MODES } from "@/lib/jobs/ocr";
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
