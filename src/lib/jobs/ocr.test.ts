import { describe, expect, it } from "vitest";
import {
  DEFAULT_OCR_LANGUAGE,
  DEFAULT_OCR_OUTPUT_MODE,
  MAX_OCR_LANGUAGES,
  OCR_LANGUAGE_CODES,
  OCR_MAX_REPORTED_CHARACTERS,
  OCR_MAX_REPORTED_PAGES,
  OCR_OUTPUT_MODES,
  buildOcrResultMeta,
  describeOcrRequest,
  isOcrLanguage,
  isOcrOutputMode,
  ocrOutputsForMode,
  OCR_DESKEW_WITH_REDO_MESSAGE,
  parseOcrOptions,
  type OcrLanguage,
} from "./ocr";

describe("OCR language + mode allowlists", () => {
  it("recognizes only curated language codes", () => {
    expect(isOcrLanguage("eng")).toBe(true);
    expect(isOcrLanguage("chi_sim")).toBe(true);
    expect(isOcrLanguage("elvish")).toBe(false);
    expect(isOcrLanguage(42)).toBe(false);
    expect(isOcrLanguage(undefined)).toBe(false);
  });

  it("recognizes only known output modes", () => {
    expect(isOcrOutputMode("searchable-pdf")).toBe(true);
    expect(isOcrOutputMode("both")).toBe(true);
    expect(isOcrOutputMode("interpretive-dance")).toBe(false);
  });

  it("maps each output mode to its formats", () => {
    expect(ocrOutputsForMode("searchable-pdf")).toEqual(["PDF"]);
    expect(ocrOutputsForMode("text")).toEqual(["TXT"]);
    expect(ocrOutputsForMode("both")).toEqual(["PDF", "TXT"]);
  });

  it("keeps the default language and output mode inside their allowlists", () => {
    expect(OCR_LANGUAGE_CODES).toContain(DEFAULT_OCR_LANGUAGE);
    expect(OCR_OUTPUT_MODES.map((m) => m.id)).toContain(
      DEFAULT_OCR_OUTPUT_MODE,
    );
  });
});

describe("parseOcrOptions", () => {
  it("applies honest defaults for an empty options bag", () => {
    const result = parseOcrOptions({});
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual({
        languages: ["eng"],
        outputMode: "searchable-pdf",
        redoOcr: false,
        deskew: false,
        rotatePages: false,
      });
    }
  });

  it("accepts a single language code or an array of codes", () => {
    const single = parseOcrOptions({ languages: "deu" });
    expect(single.ok && single.value.languages).toEqual(["deu"]);

    const many = parseOcrOptions({ languages: ["eng", "fra"] });
    expect(many.ok && many.value.languages).toEqual(["eng", "fra"]);
  });

  it("de-duplicates repeated languages while preserving order", () => {
    const result = parseOcrOptions({ languages: ["fra", "eng", "fra"] });
    expect(result.ok && result.value.languages).toEqual(["fra", "eng"]);
  });

  it("rejects an unsupported language with a field error", () => {
    const result = parseOcrOptions({ languages: ["eng", "klingon"] });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.body.error.code).toBe("unprocessable_entity");
      expect(result.error.body.error.details?.[0]?.field).toBe(
        "options.languages",
      );
      expect(result.error.body.error.message).toContain("klingon");
    }
  });

  it("refuses the languages that did not read back in the worker image, by name", () => {
    for (const code of ["pan", "pus", "snd", "uig", "khm", "mya", "yor"]) {
      const result = parseOcrOptions({ languages: ["eng", code] });
      expect(result.ok, code).toBe(false);
      if (!result.ok)
        expect(result.error.body.error.message, code).toContain(code);
    }
  });

  it("rejects an empty language list", () => {
    const result = parseOcrOptions({ languages: [] });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.body.error.code).toBe("unprocessable_entity");
    }
  });

  it("rejects more than the max number of languages", () => {
    const tooMany = OCR_LANGUAGE_CODES.slice(0, MAX_OCR_LANGUAGES + 1);
    const result = parseOcrOptions({ languages: [...tooMany] });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.body.error.message).toContain(
        String(MAX_OCR_LANGUAGES),
      );
    }
  });

  it("rejects a languages value that is neither a string nor an array", () => {
    const result = parseOcrOptions({ languages: { code: "eng" } });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.body.error.code).toBe("invalid_request");
    }
  });

  it("accepts each supported output mode", () => {
    for (const mode of OCR_OUTPUT_MODES) {
      const result = parseOcrOptions({ outputMode: mode.id });
      expect(result.ok && result.value.outputMode).toBe(mode.id);
    }
  });

  it("rejects an unknown output mode", () => {
    const result = parseOcrOptions({ outputMode: "epub" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.body.error.code).toBe("invalid_request");
      expect(result.error.body.error.details?.[0]?.field).toBe(
        "options.outputMode",
      );
    }
  });

  // CHANGED 2026-09-27. This used to assert that `skipTextPages: true` came back
  // as a switch the runner obeyed — and that off meant "re-recognize". Off never
  // meant that: OCRmyPDF aborted the whole job on the first page with text. A
  // page that already has text is now always kept, so the field no longer
  // decides anything. It stays a validated, accepted field because it is a
  // public job option (docs/WORKER_ARCHITECTURE.md) that cached pages and API
  // clients still send; a non-boolean is still a client error.
  it("still accepts a boolean skipTextPages from older clients, and rejects non-booleans", () => {
    for (const value of [true, false]) {
      const parsed = parseOcrOptions({ skipTextPages: value });
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.value.redoOcr).toBe(false);
        expect("skipTextPages" in parsed.value).toBe(false);
      }
    }

    const coerced = parseOcrOptions({ skipTextPages: "yes" });
    expect(coerced.ok).toBe(false);
    if (!coerced.ok) {
      expect(coerced.error.body.error.code).toBe("invalid_request");
    }
  });

  it("accepts an explicit redoOcr boolean, defaulting off, and rejects non-booleans", () => {
    const on = parseOcrOptions({ redoOcr: true });
    expect(on.ok && on.value.redoOcr).toBe(true);
    const off = parseOcrOptions({});
    expect(off.ok && off.value.redoOcr).toBe(false);

    const coerced = parseOcrOptions({ redoOcr: "yes" });
    expect(coerced.ok).toBe(false);
    if (!coerced.ok) {
      expect(coerced.error.body.error.code).toBe("invalid_request");
      expect(coerced.error.body.error.details?.[0]?.field).toBe(
        "options.redoOcr",
      );
    }
  });

  it("accepts an explicit deskew boolean, defaulting off, and rejects non-booleans", () => {
    const on = parseOcrOptions({ deskew: true });
    expect(on.ok && on.value.deskew).toBe(true);
    const off = parseOcrOptions({});
    expect(off.ok && off.value.deskew).toBe(false);

    const coerced = parseOcrOptions({ deskew: "yes" });
    expect(coerced.ok).toBe(false);
    if (!coerced.ok) {
      expect(coerced.error.body.error.code).toBe("invalid_request");
      expect(coerced.error.body.error.details?.[0]?.field).toBe(
        "options.deskew",
      );
    }
  });

  it("accepts cleanScan beside every other choice, leaves it out when off, and rejects non-booleans", () => {
    for (const other of [{}, { deskew: true }, { redoOcr: true }]) {
      const on = parseOcrOptions({
        cleanScan: true,
        rotatePages: true,
        ...other,
      });
      expect(on.ok && on.value).toMatchObject({ cleanScan: true, ...other });
    }
    for (const bag of [{}, { cleanScan: false }]) {
      const off = parseOcrOptions(bag);
      expect(off.ok && "cleanScan" in off.value).toBe(false);
    }
    const coerced = parseOcrOptions({ cleanScan: "yes" });
    expect(coerced.ok).toBe(false);
    if (!coerced.ok)
      expect(coerced.error.body.error.details?.[0]?.field).toBe(
        "options.cleanScan",
      );
  });

  // OCRmyPDF rejects --redo-ocr with --deskew as a usage error. The panel
  // turns each box off while the other is on, but a forged job can send
  // both: it is refused here, final and with the reason, never resolved by
  // silently dropping one of the two choices.
  it("refuses a forged job that asks for deskew AND redo OCR", () => {
    const both = parseOcrOptions({ deskew: true, redoOcr: true });
    expect(both.ok).toBe(false);
    if (!both.ok) {
      expect(both.error.body.error.code).toBe("unprocessable_entity");
      expect(both.error.body.error.message).toBe(OCR_DESKEW_WITH_REDO_MESSAGE);
      expect(both.error.body.error.details?.[0]?.field).toBe("options.deskew");
    }
    // Positive controls: each alone is accepted.
    for (const one of [{ deskew: true }, { redoOcr: true }]) {
      expect(parseOcrOptions(one).ok).toBe(true);
    }
  });
});

describe("parseOcrOptions — rotatePages (Turn pages upright)", () => {
  it("accepts an explicit rotatePages boolean, defaulting off, and rejects non-booleans", () => {
    const on = parseOcrOptions({ rotatePages: true });
    expect(on.ok && on.value.rotatePages).toBe(true);
    const off = parseOcrOptions({});
    expect(off.ok && off.value.rotatePages).toBe(false);

    for (const forged of ["yes", 1, "true"]) {
      const coerced = parseOcrOptions({ rotatePages: forged });
      expect(coerced.ok).toBe(false);
      if (!coerced.ok) {
        expect(coerced.error.body.error.code).toBe("invalid_request");
        expect(coerced.error.body.error.details?.[0]?.field).toBe(
          "options.rotatePages",
        );
      }
    }
  });

  // Unlike deskew, no pair is refused: OCRmyPDF accepts --rotate-pages with
  // --redo-ocr and with --deskew (re-measured in the image by
  // `pnpm worker:ocr-rotate-proof`). A refusal here would be a restriction
  // with no reason behind it.
  it("is accepted beside Redo existing OCR and beside Straighten crooked pages", () => {
    const redo = parseOcrOptions({ rotatePages: true, redoOcr: true });
    expect(redo.ok && redo.value).toMatchObject({
      rotatePages: true,
      redoOcr: true,
    });
    const deskew = parseOcrOptions({ rotatePages: true, deskew: true });
    expect(deskew.ok && deskew.value).toMatchObject({
      rotatePages: true,
      deskew: true,
    });
    // Positive control: the deskew + redo refusal still stands, with rotate
    // on or off, so this is not a parser that accepts everything.
    expect(
      parseOcrOptions({ rotatePages: true, deskew: true, redoOcr: true }).ok,
    ).toBe(false);
  });
});

describe("describeOcrRequest", () => {
  it("summarizes languages and output mode in human terms", () => {
    const parsed = parseOcrOptions({
      languages: ["eng", "spa"],
      outputMode: "both",
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(describeOcrRequest(parsed.value)).toBe(
        "English, Spanish → Searchable PDF + text",
      );
    }
  });
});

describe("buildOcrResultMeta — bounded, honest, schema-stable", () => {
  it("passes through real facts and counts for a both-mode run", () => {
    const meta = buildOcrResultMeta({
      engine: "ocrmypdf",
      languages: ["eng", "spa"],
      outputMode: "both",
      producedSearchablePdf: true,
      producedTextSidecar: true,
      pageCount: 12,
      textCharacters: 3456,
      meanConfidence: 0.91,
      lowConfidenceWordRatio: null,
      recognizedWords: null,
    });
    expect(meta).toEqual({
      engine: "ocrmypdf",
      languages: ["eng", "spa"],
      outputMode: "both",
      producedSearchablePdf: true,
      producedTextSidecar: true,
      pageCount: 12,
      textCharacters: 3456,
      meanConfidence: 0.91,
      // OCRmyPDF supplies no per-word data, so the shape figures stay null even when
      // a document-level mean is present. The row is absent, never a fabricated zero.
      lowConfidenceWordRatio: null,
      recognizedWords: null,
    });
  });

  it("filters languages to the allowlist, de-dupes, and caps at the max", () => {
    // A deliberately dirty set (a bogus code, a duplicate, and more than the max) —
    // cast through the input type so the builder's own sanitization is what's tested.
    const dirty = [
      "eng",
      "eng",
      "klingon",
      "spa",
      "fra",
      "deu",
      "ita",
      "por",
    ] as OcrLanguage[];
    const meta = buildOcrResultMeta({
      engine: "tesseract",
      languages: dirty,
      outputMode: "searchable-pdf",
      producedSearchablePdf: true,
      producedTextSidecar: false,
    });
    // "klingon" dropped, "eng" de-duped, and no more than MAX_OCR_LANGUAGES kept.
    expect(meta.languages).not.toContain("klingon");
    expect(meta.languages.length).toBeLessThanOrEqual(MAX_OCR_LANGUAGES);
    expect(new Set(meta.languages).size).toBe(meta.languages.length);
  });

  it("nulls a page count when no searchable PDF was produced, and a char count when no sidecar", () => {
    const textOnly = buildOcrResultMeta({
      engine: "ocrmypdf",
      languages: ["eng"],
      outputMode: "text",
      producedSearchablePdf: false,
      producedTextSidecar: true,
      pageCount: 9, // meaningless without a PDF → nulled
      textCharacters: 100,
    });
    expect(textOnly.pageCount).toBeNull();
    expect(textOnly.textCharacters).toBe(100);

    const pdfOnly = buildOcrResultMeta({
      engine: "ocrmypdf",
      languages: ["eng"],
      outputMode: "searchable-pdf",
      producedSearchablePdf: true,
      producedTextSidecar: false,
      pageCount: 4,
      textCharacters: 500, // meaningless without a sidecar → nulled
    });
    expect(pdfOnly.textCharacters).toBeNull();
    expect(pdfOnly.pageCount).toBe(4);
  });

  it("coerces bad counts to null and clamps huge ones to the bound (never NaN/∞/negative)", () => {
    const meta = buildOcrResultMeta({
      engine: "ocrmypdf",
      languages: ["eng"],
      outputMode: "both",
      producedSearchablePdf: true,
      producedTextSidecar: true,
      pageCount: Number.POSITIVE_INFINITY,
      textCharacters: -5,
    });
    expect(meta.pageCount).toBeNull();
    expect(meta.textCharacters).toBeNull();

    const clamped = buildOcrResultMeta({
      engine: "ocrmypdf",
      languages: ["eng"],
      outputMode: "both",
      producedSearchablePdf: true,
      producedTextSidecar: true,
      pageCount: OCR_MAX_REPORTED_PAGES + 10_000,
      textCharacters: OCR_MAX_REPORTED_CHARACTERS + 10_000,
    });
    expect(clamped.pageCount).toBe(OCR_MAX_REPORTED_PAGES);
    expect(clamped.textCharacters).toBe(OCR_MAX_REPORTED_CHARACTERS);
    // Fractional counts floor to an integer.
    const fractional = buildOcrResultMeta({
      engine: "ocrmypdf",
      languages: ["eng"],
      outputMode: "searchable-pdf",
      producedSearchablePdf: true,
      producedTextSidecar: false,
      pageCount: 3.9,
    });
    expect(fractional.pageCount).toBe(3);
  });

  it("keeps a confidence only when a real number in [0,1] — never invents one", () => {
    const good = buildOcrResultMeta({
      engine: "ocrmypdf",
      languages: ["eng"],
      outputMode: "searchable-pdf",
      producedSearchablePdf: true,
      producedTextSidecar: false,
      meanConfidence: 0.5,
    });
    expect(good.meanConfidence).toBe(0.5);

    for (const bad of [1.5, -0.1, Number.NaN, undefined, null]) {
      const meta = buildOcrResultMeta({
        engine: "ocrmypdf",
        languages: ["eng"],
        outputMode: "searchable-pdf",
        producedSearchablePdf: true,
        producedTextSidecar: false,
        meanConfidence: bad,
      });
      expect(meta.meanConfidence).toBeNull();
    }
  });

  it("reduces the engine to a short safe token — a stray path/text can never ride in", () => {
    const meta = buildOcrResultMeta({
      engine: "/usr/local/bin/ocrmypdf --sidecar /tmp/secret.txt",
      languages: ["eng"],
      outputMode: "searchable-pdf",
      producedSearchablePdf: true,
      producedTextSidecar: false,
    });
    expect(meta.engine).not.toContain("/");
    expect(meta.engine).not.toContain(" ");
    expect(meta.engine.length).toBeLessThanOrEqual(32);
    // An all-unsafe engine name degrades to a fixed placeholder, never empty.
    expect(
      buildOcrResultMeta({
        engine: "/// ",
        languages: ["eng"],
        outputMode: "searchable-pdf",
        producedSearchablePdf: true,
        producedTextSidecar: false,
      }).engine,
    ).toBe("unknown");
  });

  it("produces a schema-stable shape with no recognized text or nested content", () => {
    const meta = buildOcrResultMeta({
      engine: "ocrmypdf",
      languages: ["eng"],
      outputMode: "both",
      producedSearchablePdf: true,
      producedTextSidecar: true,
      pageCount: 2,
      textCharacters: 40,
    });
    // Exactly the documented keys — the shape never varies by engine/option.
    expect(Object.keys(meta).sort()).toEqual(
      [
        "engine",
        "languages",
        "lowConfidenceWordRatio",
        "meanConfidence",
        "recognizedWords",
        "outputMode",
        "pageCount",
        "producedSearchablePdf",
        "producedTextSidecar",
        "textCharacters",
      ].sort(),
    );
    // Only the languages array is non-scalar; nothing carries free text.
    for (const [key, value] of Object.entries(meta)) {
      if (key === "languages") continue;
      expect(["string", "number", "boolean", "object"]).toContain(typeof value);
      if (value !== null) expect(typeof value).not.toBe("object");
    }
  });
});

describe("parseOcrOptions — ownerPassword (a restricted PDF, backlog #11)", () => {
  // Built from code points, never typed: a control character and a
  // two-byte letter.
  const LF = String.fromCodePoint(0x0a);
  const E_ACUTE = String.fromCodePoint(0xe9);

  it("absent: no key at all, so a request without one is unchanged", () => {
    const parsed = parseOcrOptions({ languages: ["eng"] });
    expect(parsed.ok && "ownerPassword" in parsed.value).toBe(false);
  });

  it("present: carried through exactly", () => {
    const parsed = parseOcrOptions({ ownerPassword: `own ${E_ACUTE}r-1` });
    expect(parsed.ok && parsed.value.ownerPassword).toBe(`own ${E_ACUTE}r-1`);
  });

  it("refuses an empty, non-string, control-character or over-long password, never echoing it", () => {
    const secret = "SECRET-SENTINEL";
    for (const bad of [
      "",
      42,
      `${secret}${LF}`,
      `${secret}${E_ACUTE.repeat(60)}`,
    ]) {
      const parsed = parseOcrOptions({ ownerPassword: bad });
      expect(parsed.ok, String(bad)).toBe(false);
      if (parsed.ok) continue;
      expect(parsed.error.body.error.details?.[0]?.field).toBe(
        "options.ownerPassword",
      );
      expect(JSON.stringify(parsed.error)).not.toContain(secret);
    }
  });
});
