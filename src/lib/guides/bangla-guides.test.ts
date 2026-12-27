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
import {
  extractPdfText,
  extractPdfTextItems,
  textItemsToPlainText,
  type PdfTextReader,
} from "@/lib/pdf/text";
import { withoutUnmappedGlyphs } from "@/lib/pdf/text-unmapped";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";
import { withoutNames } from "@/tests/named-letters-page";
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
/** Every guide whose slug, title or search keywords name Bangla or Bengali. */
const banglaGuides = () =>
  guides
    .filter((g) =>
      /bangla|bengali/i.test([g.slug, g.title, ...g.keywords].join(" ")),
    )
    .map((g) => g.slug);
/**
 * Every guide that mentions Bangla or Bengali anywhere in its text: the set a
 * promise about Bangla output can sit in. A guide about Bangla is not the
 * only place one can (guard review, 2026-12-06): the general translate guide
 * offers the reflowed PDF "and Bengali" without naming Bangla in its title.
 */
const guidesMentioningBangla = () =>
  guides
    .filter((g) => /bangla|bengali/i.test(strings(g).join("\n")))
    .map((g) => g.slug);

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
 *
 * That day was 2026-12-26: Chromium writes what its letters are beside the
 * shapes, and PDF to Text reads it. So the check is INVERTED in one half: the
 * printed lines come back, and the guide says so of such a file. The other half
 * stands, on the same page with those names taken out: a PDF that does not say
 * what its letters are still comes out wrong, the guide must still say so and
 * point to the picture route, and must still not promise that Bangla comes
 * through whatever the file is.
 */
describe("the extract-text guide says what PDF to Text really gives for Bangla", () => {
  const FIXTURE = path.resolve(
    "src/tests/fixtures/bangla-text/chromium-noto-bengali.pdf",
  );
  /**
   * The ban list, with the corpus it was written from (CLAUDE.md rule 1:
   * every shipped sentence is caught, and every pattern catches a shipped
   * sentence). The first entry alone was cleared by a second wording of the
   * same promise in the same section (verifier, 2026-11-29): "the text in
   * the file is still right", two sentences after the new warning, on the
   * very fixture this test runs, where 0 of 3 lines come back right. The
   * third is the FAQ that sent readers to PDF to Word with a bare "Yes":
   * PDF to Word reads stored text with poppler, in drawn order too, and
   * nobody has run a Bangla PDF through it. The Bangla PDF to Word guide
   * carried two of the same shapes, so both guides are scanned.
   */
  const PROMISES: {
    pattern: RegExp;
    shipped: string[];
    /**
     * The guide where the promise is TRUE, because there it is said of the
     * translate job's .md and .txt files only (checked below, sentence by
     * sentence). Everywhere else it is banned.
     */
    trueIn?: string;
  }[] = [
    {
      pattern: /comes? through as Bangla|Bangla comes through/i,
      shipped: [
        "PDF to Text takes out the text the PDF stores, in your browser, and saves it as a UTF-8 .txt file, so Bangla comes through as Bangla.",
      ],
    },
    {
      pattern: /\b(?:is|are) still (?:right|correct)\b/i,
      shipped: [
        "To see the Bangla in the .txt file, open it in an editor such as Notepad or TextEdit. If the letters show as empty boxes, no Bengali font is installed on that computer; the text in the file is still right.",
        "If the letters show as empty boxes, the computer has no Bengali font installed; the text in the file is still correct, and it shows once a Bengali font is installed.",
        // The translate guide (2026-12-06): "the files" took in the reflowed
        // PDF, whose Bangla pdf.js reads back wrong (see the describe below).
        "Bangla text in the files is Unicode, so you can search it, copy it and edit it. If it shows as empty boxes on your computer, no Bengali font is installed there; the text in the file is still right, and it shows once a Bengali font is installed.",
      ],
    },
    {
      pattern:
        /carries selectable text into|carries that text across as it is/i,
      shipped: [
        "Yes. PDF to Word carries selectable text into a DOCX file, and for a scan its OCR option reads the page first; the Bangla PDF to Word guide walks through it.",
        "No. If you can select the words in your PDF viewer and they paste as Bangla letters, leave “Recognise text in scans (OCR)” unticked and PDF to Word carries that text across as it is.",
      ],
    },
    {
      // The same promise as "the text in the file is still right", in the
      // words the translate guide's rewrite (2026-12-06) used; the second
      // pattern did not catch it (guard review: pasted into the extract
      // guide, where PDF to Text's .txt is wrong, it shipped green).
      pattern:
        /\b(?:letters|characters|text) in the file (?:is|are) unchanged\b/i,
      shipped: [
        "When the translation is in Bangla, the Markdown and text files hold it as Unicode, exactly as it was translated, so you can search it, copy it and edit it there. If it shows as empty boxes, no Bengali font is installed on that computer; the letters in the file are unchanged, and they show once a Bengali font is installed.",
      ],
      trueIn: TRANSLATE,
    },
  ];
  const BANGLA_WORD = "how-to-convert-bangla-pdf-to-word";
  const legacyReader = () => import("pdfjs-dist/legacy/build/pdf.mjs");
  const g = guide(EXTRACT);
  const typed = strings(
    g?.sections.find((s) => s.id === "typed-bangla") ?? null,
  ).join("\n");
  const steps = strings(g?.steps ?? null).join("\n");

  const printedPdf = () => new Uint8Array(readFileSync(FIXTURE));
  async function linesBack(bytes: Uint8Array): Promise<boolean[]> {
    const got = await extractPdfText(bytes, legacyReader);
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

  it("positive controls: every shipped promise is caught, and every pattern catches one", () => {
    expect(PROMISES.length).toBeGreaterThanOrEqual(3);
    const corpus = PROMISES.flatMap((p) => p.shipped);
    expect(corpus.length).toBeGreaterThanOrEqual(5);
    for (const sentence of corpus)
      expect(
        PROMISES.some((p) => p.pattern.test(sentence)),
        sentence,
      ).toBe(true);
    for (const p of PROMISES)
      expect(
        corpus.some((s) => p.pattern.test(s)),
        String(p.pattern),
      ).toBe(true);
    // Health: the second guide is there to be scanned.
    expect(textOf(BANGLA_WORD).length).toBeGreaterThan(2000);
    // Health of the discovered set: every known Bangla guide is a member
    // (a blind filter would scan nothing and pass), and it is a handful,
    // not the whole catalogue (a filter that matched everything would hide
    // which guides the bans are about).
    const found = banglaGuides();
    for (const slug of [TRANSLATE, EXTRACT, BANGLA_WORD])
      expect(found, slug).toContain(slug);
    expect(found.length).toBeLessThanOrEqual(guides.length / 4);
    // The wider set the bans run over holds the narrow one and more (the
    // general translate guide), and is still not the whole catalogue.
    const mentioning = guidesMentioningBangla();
    for (const slug of [...found, "how-to-translate-a-pdf"])
      expect(mentioning, slug).toContain(slug);
    expect(mentioning.length).toBeLessThanOrEqual(guides.length / 3);
    // A promise allowed in one guide is allowed in a real one.
    for (const p of PROMISES)
      if (p.trueIn) expect(guide(p.trueIn), p.trueIn).toBeDefined();
  });

  it("PDF to Text returns the printed Bangla whole, and the guide says so of a PDF from Chrome (Word and LibreOffice: joined-scripts-copy.test.ts)", async () => {
    expect(await linesBack(printedPdf())).toEqual([true, true, true]);
    expect(typed).toMatch(
      /Word, Chrome and LibreOffice also write down what a joined letter is, and then the text comes out in reading order/,
    );
    expect(g?.intro.join("\n")).toMatch(
      /A PDF saved from Word, Chrome or LibreOffice says what its joined letters are, and the words come out as you read them/,
    );
  }, 30_000);

  it("while it gets Bangla wrong that the file does not name, the guide says so, points to the picture route, and promises nothing", async () => {
    const back = await linesBack(await withoutNames(printedPdf()));
    // The exit condition is the PROPERTY: every printed line comes back.
    expect(
      back.every(Boolean),
      "PDF to Text now returns Bangla that the PDF does not name: rewrite the guide's warning (typed-bangla section, step 2, intro) and this test",
    ).toBe(false);
    // The set is DISCOVERED, not named (CLAUDE.md rule 4): it named EXTRACT
    // and BANGLA_WORD, and the translate guide shipped "the text in the file
    // is still right" beside them for a week.
    for (const slug of guidesMentioningBangla())
      for (const p of PROMISES)
        if (p.trueIn !== slug)
          expect(textOf(slug), slug).not.toMatch(p.pattern);
    // Where a promise is allowed, it is said only in a passage about the
    // translate job's Markdown and text files, never of the PDF.
    for (const p of PROMISES) {
      if (!p.trueIn) continue;
      const passages = strings(guide(p.trueIn) ?? null).filter((s) =>
        p.pattern.test(s),
      );
      expect(passages.length, String(p.pattern)).toBeGreaterThanOrEqual(1);
      for (const s of passages)
        expect(s, p.trueIn).toMatch(/the Markdown and text files hold it/);
    }
    // A route that reads the stored text in drawn order is offered only
    // with the same warning: every FAQ answer in the extract guide that
    // names PDF to Word, and the Word guide's answer for selectable Bangla.
    const wordName = getToolBySlug("pdf-to-word")?.name ?? "";
    expect(wordName.length).toBeGreaterThan(3);
    const routed = [
      ...(g?.faq ?? []).filter((f) => f.answer.includes(wordName)),
      ...(guide(BANGLA_WORD)?.faq ?? []).filter((f) =>
        /selectable/i.test(f.question),
      ),
    ];
    expect(routed.length).toBeGreaterThanOrEqual(2);
    for (const f of routed) {
      expect(f.answer, f.question).toMatch(/wrong order/);
      expect(f.answer, f.question).toMatch(/pictures?/);
    }
    for (const part of [typed, steps]) {
      expect(part).toMatch(/wrong order/);
      expect(part).toMatch(/missing/);
      expect(part).toMatch(/pictures?/);
    }
    expect(g?.intro.join("\n")).toMatch(/wrong order/);
    expect(g?.description).not.toMatch(/when the words are selectable/);
  }, 30_000);
});

/**
 * The translate guide said "Bangla text in the files is Unicode, so you can
 * search it, copy it and edit it ... the text in the file is still right",
 * and "the files" took in the reflowed PDF. A real production job
 * (2026-12-06, fixtures `translate-job-bn.*`) says otherwise for the PDF:
 * Xpdf's pdftotext 4.00 reads its 131 Bengali characters back exactly,
 * through the `/ActualText` Chromium writes, but pdf.js, which Firefox's
 * viewer and many web viewers copy from, reads 116: "শিশুরা" comes back with
 * the vowel sign first and a space inside, "শেষ" loses its vowel sign, and
 * the joined letters of "গ্রন্থাগারটি" go missing.
 *
 * The earlier proof script (`.claude/prove-translate-pdf.ts`) passed this PDF:
 * it compared SETS of letters, and accepted a check named "pdfjs missing is
 * conjunct only". So this compares the Bengali characters as a SEQUENCE, and
 * holds the copy to the result in both directions: while pdf.js reads it
 * wrong, the guide must state the caveat and point to the .txt; the day it
 * reads it right, this goes red.
 *
 * The fixture is a measurement of what production prints, and production can
 * change underneath it (a new Chromium or font in the worker image). So it
 * has an age limit: past it, this goes red until a real job is run again
 * and both files are replaced (the fixture README says how).
 */
describe("the translate guide says copying Bangla from its PDF may not be exact, while pdf.js reads it wrong", () => {
  const DIR = path.resolve("src/tests/fixtures/bangla-text");
  const txt = readFileSync(path.join(DIR, "translate-job-bn.txt"), "utf8");
  /** The day the fixture was taken from a real production job. */
  const MEASURED_ON = "2026-12-06";
  /** Half a year: long enough not to churn, short enough to see a new image. */
  const MAX_FIXTURE_DAYS = 183;
  const staleFixture = (days: number) =>
    `translate-job-bn.* were taken from production on ${MEASURED_ON}, ${days} days ago: run one real Translate PDF job into Bengali, replace both files (fixture README) and move MEASURED_ON`;
  const bengaliRun = (s: string) =>
    [...s.normalize("NFC")].filter((c) => BENGALI_SCRIPT.test(c)).join("");
  const section = strings(
    guide(TRANSLATE)?.sections.find((s) => s.id === "what-you-get-back") ??
      null,
  ).join("\n");
  /**
   * The caveat as a CLAIM, not as words: one sentence that says copying may
   * not be exact and what goes wrong, in that order, and one that sends the
   * reader to the text files. Four separate word matches passed a sentence
   * that denied the caveat while using all four words (guard review,
   * 2026-12-06; the negative control below is that sentence).
   */
  const statesCopyCaveat = (text: string) =>
    /copying from it may not be exact: in some PDF viewers, vowel signs come out in the wrong order or go missing, parts of joined letters go missing/.test(
      text,
    ) &&
    /Copy text you want to reuse from the \.txt or \.md file instead/.test(
      text,
    );

  /**
   * Bengali characters pdf.js itself gives back, as other viewers copy them.
   * Until 2026-12-26 that was PDF to Text's own chain, which now reads the
   * /ActualText: the sentence is about other people's viewers, not about us.
   */
  async function readBack(bytes: Uint8Array): Promise<string> {
    const { pages } = await extractPdfTextItems(
      bytes,
      () =>
        import("pdfjs-dist/legacy/build/pdf.mjs") as ReturnType<PdfTextReader>,
    );
    const text = pages.map((p) => textItemsToPlainText(p.drawn)).join("\n");
    // Health: the file is typed text, not a scan.
    expect(text.trim()).not.toBe("");
    return bengaliRun(text.replaceAll("\0", ""));
  }
  const jobPdf = () =>
    new Uint8Array(readFileSync(path.join(DIR, "translate-job-bn.pdf")));

  it("health: Bangla on both sides, the reader reads Bangla, and the fixture is recent", async () => {
    const want = bengaliRun(txt);
    expect(want.length).toBeGreaterThanOrEqual(100);
    // The comparison ignores layout only: the same text with other spacing
    // and line breaks compares equal, so a "different" below is the letters.
    expect(bengaliRun(txt.replace(/\s+/g, "  \n "))).toBe(want);
    // The reader reads Bangla from the PDF, so a "different" is not "none".
    expect((await readBack(jobPdf())).length).toBeGreaterThanOrEqual(
      want.length / 2,
    );
    expect(section.length).toBeGreaterThan(300);
    const days = Math.floor(
      (Date.now() - Date.parse(MEASURED_ON)) / (24 * 60 * 60 * 1000),
    );
    expect(days).toBeGreaterThanOrEqual(0);
    // A calendar age, not a timing bound: exempt in wall-clock-exempt.ts.
    expect(days, staleFixture(days)).toBeLessThanOrEqual(MAX_FIXTURE_DAYS);
  }, 30_000);

  it("positive control: through the same chain, a Bangla PDF pdf.js reads exactly compares 'same'", async () => {
    // Consonants and a full stop only: nothing reordered, nothing joined, so
    // the drawn order is the reading order and pdf.js has nothing to get
    // wrong. If this does not compare equal, the comparison cannot say
    // "same" at all, and the red-on-fix exit below could never fire.
    const SIMPLE = "কখগঘ চছজ তথদ নপব।";
    const { PDFDocument } = await import("pdf-lib");
    const doc = await PDFDocument.create();
    const font = await embedDrawingFont(doc, [SIMPLE]);
    doc.addPage([400, 200]).drawText(SIMPLE, { x: 24, y: 100, size: 20, font });
    const back = await readBack(await doc.save());
    expect(back).toBe(bengaliRun(SIMPLE));
    // ...and the job's PDF, through the same chain, does not.
    expect(await readBack(jobPdf())).not.toBe(bengaliRun(txt));
  }, 30_000);

  it("negative control: a sentence that denies the caveat in its words is not the caveat", () => {
    expect(
      statesCopyCaveat(
        "Some guides say copying from it is not exact, but nothing comes out in the wrong order and nothing goes missing: copy from the PDF as freely as from the .txt file.",
      ),
    ).toBe(false);
    expect(statesCopyCaveat("")).toBe(false);
  });

  it("while pdf.js reads the job's Bangla PDF wrong, the guide states the caveat and points to the .txt", async () => {
    const same = (await readBack(jobPdf())) === bengaliRun(txt);
    // The exit condition is the PROPERTY: pdf.js reads the PDF back exactly.
    // The copy says "some PDF viewers", and pdf.js is the one measured here.
    expect(
      same,
      "pdf.js now reads Translate PDF's Bangla PDF back exactly. Before rewriting BANGLA_PDF_COPY_SENTENCE in catalog.ts, copy from a fresh job's PDF in Chrome, Edge and Preview too: the copy says 'some PDF viewers', not pdf.js",
    ).toBe(false);
    if (pairGetsReflowedPdf()) expect(statesCopyCaveat(section)).toBe(true);
    else expect(section).not.toMatch(/carries its own Bengali font/);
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
