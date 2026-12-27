// @vitest-environment node
/**
 * The in-image OCR languages proof must be able to FAIL on each thing it
 * claims to check — a pack the image lacks, a word OCR dropped, and the
 * defect right-to-left text is prone to: words that come back reversed or out
 * of reading order. Run here on stubs, since this machine has no Tesseract;
 * the real engines are only in the image (`pnpm worker:ocr-languages-proof`).
 */
import { describe, expect, it } from "vitest";
import { OCR_LANGUAGE_CODES } from "@/lib/jobs/ocr";
import {
  LETTER_RECALL,
  OCR_LANGUAGE_CANDIDATES,
  OCR_LANGUAGE_SAMPLES,
  parseListLangs,
  runOcrCandidateProof,
  runOcrLanguagesProof,
  sampleVerdict,
  type OcrLanguagesProofDeps,
} from "./ocr-languages-proof";
import type { Processor, ProcessorResult } from "./processor/types";

const sample = (code: string) =>
  OCR_LANGUAGE_SAMPLES.find((s) => s.code === code)!;

/** Each word's characters reversed: what a visual-order text layer yields. */
const reversedWords = (t: string) =>
  t
    .split(" ")
    .map((w) => [...w].reverse().join(""))
    .join(" ");

describe("sampleVerdict", () => {
  it("passes the words in order, with layout noise around them", () => {
    const heb = sample("heb");
    expect(sampleVerdict(heb, `\n${heb.text}\n\f`).ok).toBe(true);
    expect(sampleVerdict(sample("ell"), "ΚΑΛΗΜΕΡΑ κοσμε, σημερα.").ok).toBe(
      true,
    );
  });

  it("fails RTL words reversed, and words out of reading order", () => {
    const ara = sample("ara");
    expect(sampleVerdict(ara, reversedWords(ara.text)).ok).toBe(false);
    const backwards = ara.text.split(" ").reverse().join(" ");
    const verdict = sampleVerdict(ara, backwards);
    expect(verdict).toMatchObject({ ok: false });
    expect(verdict.detail).toMatch(/not in reading order/);
  });

  it("fails a missing word, naming how many", () => {
    const tam = sample("tam");
    const two = tam.text.split(" ").slice(0, 2).join(" ");
    expect(sampleVerdict(tam, two).detail).toMatch(/^1 of 3 words missing/);
  });

  it("compares an unspaced script by its characters in order, one in five may be lost", () => {
    const zh = sample("chi_tra");
    const chars = [...zh.text];
    expect(sampleVerdict(zh, chars.join(" ")).ok).toBe(true);
    // EXCERPT, container run 40158373197: 繁 read as 篆, 中 as "r" — 11/13.
    expect(sampleVerdict(zh, "我們今天在臺北學習篆體r 文")).toMatchObject({
      ok: true,
      detail: "11 of 13 characters, in order",
    });
    // Three lost, or only the tail read (the first run's shape): not read.
    expect(sampleVerdict(zh, chars.slice(3).join("")).ok).toBe(false);
    expect(sampleVerdict(zh, chars.slice(-3).join("")).ok).toBe(false);
    // The Simplified spelling of the same sentence is not the Traditional text.
    expect(sampleVerdict(zh, "我们今天在台北学习繁体中文").ok).toBe(false);
  });

  // EXCERPTS from container run 40157223722, as read there.
  it("reads a right-to-left layer as poppler returns it: in order, wrapped in bidi marks", () => {
    const RLE = String.fromCodePoint(0x202b);
    const PDF_MARK = String.fromCodePoint(0x202c);
    const ara = sample("ara");
    // Until the fold dropped U+202A–U+202E this was "2 of 3 words missing".
    expect(
      sampleVerdict(ara, `${RLE}مرحبا بالعالم الیوم${PDF_MARK}`),
    ).toMatchObject({ ok: true });
    // The DOCX made from that same PDF: letters reversed, one per "word".
    const docx = sampleVerdict(ara, "م و ی ل ا م ل ا ع ل ا ب ا ب ح ر م");
    expect(docx.ok).toBe(false);
  });

  it("every sample is an offered language, and the set is not trivially small", () => {
    expect(OCR_LANGUAGE_SAMPLES.length).toBeGreaterThanOrEqual(10);
    for (const s of OCR_LANGUAGE_SAMPLES)
      expect(OCR_LANGUAGE_CODES).toContain(s.code);
    expect(OCR_LANGUAGE_SAMPLES.filter((s) => s.rtl).length).toBeGreaterThan(1);
  });
});

/** `text` with every `n`th letter turned into another one. */
const misread = (text: string, n: number) =>
  [...text].map((c, i) => (c !== " " && i % n === n - 1 ? "#" : c)).join("");

describe("a whole sentence (2026-12-23): judged by its letters", () => {
  const sentences = OCR_LANGUAGE_SAMPLES.filter((s) => s.sentence);

  it("covers the 25 languages added that day, one control per new script", () => {
    expect(sentences).toHaveLength(25);
    // Czech for Latin, Bulgarian for Cyrillic, and each script of its own.
    expect(sentences.filter((s) => s.control).map((s) => s.code)).toEqual([
      "ces",
      "bul",
      "ori",
      "kan",
      "mal",
      "sin",
      "amh",
    ]);
  });

  it("reads each one back as itself, and holds no mark a reader cannot see", () => {
    for (const s of sentences) {
      expect(sampleVerdict(s, `\n${s.text}\n`).ok, s.code).toBe(true);
      // A joiner or a direction mark would be a letter no engine returns.
      expect(/[\p{Cf}\p{Cc}]/u.test(s.text), s.code).toBe(false);
    }
  });

  it("forgives one letter in twenty-three and not one in five", () => {
    for (const s of sentences) {
      expect(sampleVerdict(s, misread(s.text, 23)).ok, s.code).toBe(true);
      expect(sampleVerdict(s, misread(s.text, 4)).ok, s.code).toBe(false);
    }
    expect(LETTER_RECALL).toBe(0.9);
  });

  it("fails a Latin sentence that lost its own letters, which its count of letters would pass", () => {
    for (const code of ["ces", "ron", "hun", "dan", "nor", "fin", "aze"]) {
      const s = sample(code);
      const plain = [...s.text]
        .map((c) => (/[a-z ]/i.test(c) ? c : "e"))
        .join("");
      const verdict = sampleVerdict(s, plain);
      expect(verdict.ok, code).toBe(false);
      expect(verdict.detail, code).toMatch(/ 0 of \d+ own letters/);
    }
    // Why the rule exists: Danish read with English selected keeps over nine
    // letters in ten.
    const dan = sampleVerdict(
      sample("dan"),
      "Alle mennesker er fodt frie og lige i veerdighed og rettigheder",
    );
    expect(dan.detail).toMatch(/^50 of 52 letters in order, 0 of 2 own/);
    // Half of them lost: enough letters in all, too few of its own.
    const ces = sampleVerdict(
      sample("ces"),
      sample("ces").text.replaceAll("í", "i").replace("š", "s"),
    );
    expect(ces.ok).toBe(false);
    expect(ces.detail).toMatch(/^5[01] of 55 letters in order, [345] of 8 own/);
  });

  it("fails a right-to-left sentence whose letters came back reversed", () => {
    // Arabic's words judged as a sentence: no right-to-left language has a
    // sentence sample of its own.
    const ara = { ...sample("ara"), sentence: true };
    expect(sampleVerdict(ara, ara.text).ok).toBe(true);
    expect(sampleVerdict(ara, reversedWords(ara.text)).ok).toBe(false);
  });
});

describe("a withdrawn language tried again", () => {
  const attempt = async (reads: (engine: string) => boolean, has = true) => {
    const lines: string[] = [];
    const engine = (name: string) => async (scan: Uint8Array) => ({
      code: reads(name) ? 0 : 1,
      text: reads(name) ? new TextDecoder().decode(scan) : "",
      stderr: reads(name) ? "" : "Error in boxClipToRectangle",
    });
    const code = await runOcrCandidateProof("pan", {
      listLangs: async () => (has ? "langs:\neng\npan\n" : "langs:\neng\n"),
      renderHtml: async () =>
        new TextEncoder().encode(OCR_LANGUAGE_CANDIDATES.pan),
      scan: async (typed) => typed,
      engines: { tesseract: engine("tesseract"), ocrmypdf: engine("ocrmypdf") },
      log: (l) => lines.push(l),
    });
    return { code, text: lines.join("\n") };
  };

  it("0 while an engine fails on it, printing what the engine said", async () => {
    const r = await attempt((e) => e === "tesseract");
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/ocrmypdf said: Error in boxClip/);
  });
  it("1, red, once both read it, so that it is offered again", async () => {
    expect((await attempt(() => true)).code).toBe(1);
  });
  it("2 without the pack", async () => {
    expect((await attempt(() => true, false)).code).toBe(2);
  });
});

describe("parseListLangs", () => {
  it("reads Tesseract's listing, header and osd excluded", () => {
    const out =
      'List of available languages in "/usr/share/tesseract-ocr/5/tessdata/" (3):\neng\nosd\nchi_tra\n';
    expect(parseListLangs(out)).toEqual(["eng", "chi_tra"]);
  });
});

// ── the proof, on stubs ─────────────────────────────────────────────────────

const enc = (t: string) => new TextEncoder().encode(t);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const RTL_TEXTS = new Set(
  OCR_LANGUAGE_SAMPLES.filter((s) => s.rtl).map((s) => s.text),
);

/**
 * "PDFs" whose text is the sample words; a scan is the same bytes tagged.
 * Modelled on container run 40157223722: the searchable PDF's layer holds
 * a right-to-left line IN ORDER, wrapped in RLE…PDF marks, and a DOCX made
 * from it holds the line's letters reversed, one per "word".
 */
const RLE = String.fromCodePoint(0x202b);
const POP = String.fromCodePoint(0x202c);
const measuredDocx = (t: string) =>
  [...t.replace(/ /g, "")].reverse().join(" ");

function stubDeps(
  over: {
    installed?: readonly string[];
    ocrText?: (code: string, words: string) => string;
    rtlDocxInOrder?: boolean;
    docxText?: (words: string) => string;
  } = {},
): { deps: OcrLanguagesProofDeps; lines: string[] } {
  const lines: string[] = [];
  const wordsOf = (html: string) => /<p>(.*)<\/p>/.exec(html)![1]!;
  const ocrText = over.ocrText ?? ((_code, words) => words);
  const layerOf = (text: string) =>
    RTL_TEXTS.has(text) ? `${RLE}${text}${POP}` : text;
  const ocr: Processor = {
    id: "ocr",
    tools: ["ocr-pdf"],
    supports: () => true,
    capability: () => ({
      id: "ocr",
      tools: ["ocr-pdf"],
      ready: true,
      detail: "",
    }),
    async process(input): Promise<ProcessorResult> {
      const words = dec(input.inputs[0]!.bytes).replace(/^SCAN:/, "");
      const code = (input.options.languages as string[])[0]!;
      const text = ocrText(code, words);
      return {
        ok: true,
        artifacts: [
          {
            filename: "a.pdf",
            contentType: "application/pdf",
            bytes: enc(`TEXT:${layerOf(text)}`),
          },
          { filename: "a.txt", contentType: "text/plain", bytes: enc(text) },
        ],
      } as unknown as ProcessorResult;
    },
  };
  const docxText = over.docxText ?? ((w: string) => w);
  const pdfToWord: Processor = {
    ...ocr,
    id: "pdf-office-export",
    async process(input): Promise<ProcessorResult> {
      const raw = dec(input.inputs[0]!.bytes);
      // OCR on: the scan's words. OCR off: the text layer it was given.
      const words = (
        raw.startsWith("SCAN:") ? raw.slice(5) : raw.replace(/^TEXT:/, "")
      )
        .split(RLE)
        .join("")
        .split(POP)
        .join("");
      const out =
        RTL_TEXTS.has(words) && !over.rtlDocxInOrder
          ? measuredDocx(words)
          : docxText(words);
      return {
        ok: true,
        artifacts: [
          {
            filename: "a.docx",
            contentType: "application/zip",
            bytes: enc(out),
          },
        ],
      } as unknown as ProcessorResult;
    },
  };
  return {
    lines,
    deps: {
      listLangs: async () =>
        `List of available languages:\n${(over.installed ?? OCR_LANGUAGE_CODES).join("\n")}\nosd\n`,
      renderHtml: async (html) => enc(`TEXT:${wordsOf(dec(html))}`),
      scan: async (typed) => enc(`SCAN:${dec(typed).replace(/^TEXT:/, "")}`),
      // A typed page or OCR output has text; a scan has none.
      pdfText: async (pdf) =>
        dec(pdf).startsWith("TEXT:") ? dec(pdf).slice(5) : "",
      ocr,
      pdfToWord,
      docxText: async (d) => dec(d),
      log: (l) => lines.push(l),
    },
  };
}

/** English "reads" Greek as Latin lookalikes; every right pack reads it. */
const honestEngine = (code: string, words: string) =>
  code === "eng" ? "Kaliuepa koaue anuepa" : words;

describe("runOcrLanguagesProof", () => {
  it("passes the image as measured: every sidecar and layer in order, RTL DOCX only measured", async () => {
    const { deps, lines } = stubDeps({ ocrText: honestEngine });
    expect(await runOcrLanguagesProof(deps)).toBe(0);
    expect(lines.at(-1)).toBe("OCR LANGUAGES PROOF: PASS");
    expect(
      lines.some((l) =>
        l.startsWith(
          "PASS POSITIVE CONTROL: Greek read as English fails the verdict: 3 of 3 words missing (καλημερα κοσμε σημερα)",
        ),
      ),
    ).toBe(true);
    for (const s of OCR_LANGUAGE_SAMPLES) {
      for (const reader of ["text sidecar", "searchable PDF text layer"])
        expect(
          lines.some(
            (l) => l.startsWith(`PASS ${s.code}`) && l.includes(reader),
          ),
          `${s.code} ${reader}`,
        ).toBe(true);
      // Every offered-to-Word sample reached the DOCX; what became of every
      // withheld one there is printed.
      expect(
        lines.some((l) =>
          s.rtl
            ? l.startsWith(`MEASURED ${s.code}`) && l.includes("not in order")
            : l.startsWith(`PASS ${s.code}`) &&
              l.includes("pdf-to-word (ocr) DOCX"),
        ),
        s.code,
      ).toBe(true);
    }
  });

  // Until 2026-12-27 this proof FAILED on such a DOCX, so that the withholding
  // was revisited. PDF to Word reads these scripts in order since that day.
  it("says so where a right-to-left DOCX reads in order, and passes", async () => {
    const { deps, lines } = stubDeps({
      ocrText: honestEngine,
      rtlDocxInOrder: true,
    });
    expect(await runOcrLanguagesProof(deps)).toBe(0);
    expect(
      lines.filter((l) => l.startsWith("MEASURED") && /: reads in/.test(l)),
    ).toHaveLength(RTL_TEXTS.size);
  });

  it("fails a pack the image does not list, by name", async () => {
    const { deps, lines } = stubDeps({
      ocrText: honestEngine,
      installed: OCR_LANGUAGE_CODES.filter((c) => c !== "tel"),
    });
    expect(await runOcrLanguagesProof(deps)).toBe(1);
    expect(lines).toContain(
      "FAIL every offered language is installed: missing tel",
    );
  });

  it("fails a DOCX whose words came back reversed", async () => {
    const greek = sample("ell").text;
    const { deps, lines } = stubDeps({
      ocrText: honestEngine,
      docxText: (w) => (w === greek ? reversedWords(w) : w),
    });
    expect(await runOcrLanguagesProof(deps)).toBe(1);
    expect(
      lines.filter((l) => l.startsWith("FAIL ell pdf-to-word (ocr) DOCX")),
    ).toHaveLength(1);
  });

  it("fails when the wrong-language control READS the words — the verdict is then blind", async () => {
    const { deps, lines } = stubDeps({ ocrText: (_c, w) => w });
    expect(await runOcrLanguagesProof(deps)).toBe(1);
    expect(lines.some((l) => l.startsWith("FAIL POSITIVE CONTROL"))).toBe(true);
  });

  it("is 2 (cannot conclude), never a pass, without Tesseract or Chromium", async () => {
    const none = stubDeps({ ocrText: honestEngine });
    none.deps.listLangs = async () => null;
    expect(await runOcrLanguagesProof(none.deps)).toBe(2);
    const noChromium = stubDeps({ ocrText: honestEngine });
    noChromium.deps.renderHtml = null;
    expect(await runOcrLanguagesProof(noChromium.deps)).toBe(2);
  });
});
