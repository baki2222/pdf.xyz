/**
 * OCR job contract — the typed, framework-agnostic options and result shapes for
 * the "OCR PDF" secure-worker tool, plus a strict validator for the free-form
 * `options` bag a job request carries.
 *
 * This is the OCR analogue of the compression options in
 * `@/lib/workers/compression/engine.ts`: pure data plus one pure parser — no
 * Next.js, no storage, no OCR engine. It defines exactly what an OCR request may
 * ask for (which languages, what output) and what a completed OCR job reports
 * back, so the UI, the future worker, and the docs all share one honest source
 * of truth. It depends only on `./responses`, so a client component can import
 * the validator without pulling in the tools catalog or any Node built-in.
 *
 * Honesty rules:
 *  - Nothing here runs OCR or fabricates recognized text. `parseOcrOptions`
 *    validates a request; the result-metadata types describe what a REAL
 *    processor fills in once one is wired behind the adapter contract.
 *  - The language set is a curated allowlist (ISO 639-2/T codes, Tesseract
 *    naming). An unknown code is rejected, never silently dropped.
 */

import { apiError, type ParseResult } from "./responses";
import { parsePassword } from "./pdf-password";

/**
 * A supported OCR recognition language (Tesseract / ISO 639-2/T code).
 *
 * Derived from {@link OCR_LANGUAGES} rather than restated, so the list below is the
 * only place a language is declared. When this union was maintained by hand it was a
 * third copy of the same set — after the Dockerfile and the list itself — and adding
 * a language meant remembering all three.
 */
export type OcrLanguage = (typeof OCR_LANGUAGES)[number]["code"];

/** A language plus its human label, for menus and docs. */
export interface OcrLanguageInfo {
  /** Tesseract language code (also the value sent in a job's `options`). */
  code: OcrLanguage;
  label: string;
}

/**
 * OCR language allowlist — the menu the tool page shows and the set the job API
 * accepts. Every entry is a promise: the worker image must ship the matching
 * `tesseract-ocr-<code>` pack, and `src/deploy/ocr-languages.test.ts` fails the
 * build if it does not. Extend the pack and this list in the same change, never
 * this list first.
 *
 * It deliberately mirrors the translation languages in `./translate-pdf`. A user
 * who can translate a Vietnamese PDF should be able to OCR a scanned one; when the
 * two lists drifted, OCR silently lagged translation by seven languages.
 *
 * Choosing the wrong language does not fail — Tesseract matches glyph shapes
 * against the model it was given and returns confident-looking nonsense, so a
 * Bengali page read as English comes back as Latin gibberish. That makes coverage
 * a correctness concern, not a nice-to-have.
 */
export const OCR_LANGUAGES = [
  { code: "eng", label: "English" },
  { code: "spa", label: "Spanish" },
  { code: "fra", label: "French" },
  { code: "deu", label: "German" },
  { code: "ita", label: "Italian" },
  { code: "por", label: "Portuguese" },
  { code: "nld", label: "Dutch" },
  { code: "rus", label: "Russian" },
  { code: "ukr", label: "Ukrainian" },
  { code: "pol", label: "Polish" },
  { code: "swe", label: "Swedish" },
  { code: "tur", label: "Turkish" },
  { code: "chi_sim", label: "Chinese (Simplified)" },
  { code: "jpn", label: "Japanese" },
  { code: "kor", label: "Korean" },
  { code: "vie", label: "Vietnamese" },
  { code: "ind", label: "Indonesian" },
  { code: "tha", label: "Thai" },
  { code: "ara", label: "Arabic" },
  { code: "hin", label: "Hindi" },
  { code: "ben", label: "Bengali" },
  // Added 2026-10-25, each with its `tesseract-ocr-<code>` pack in the same
  // change (src/deploy/ocr-languages.test.ts holds the two together, and
  // `pnpm worker:ocr-languages-proof` asks the built image's own Tesseract).
  { code: "chi_tra", label: "Chinese (Traditional)" },
  { code: "ell", label: "Greek" },
  { code: "heb", label: "Hebrew" },
  { code: "fas", label: "Persian" },
  { code: "urd", label: "Urdu" },
  { code: "mar", label: "Marathi" },
  { code: "nep", label: "Nepali" },
  { code: "guj", label: "Gujarati" },
  // Punjabi (`pan`) was added with these and withdrawn the same day: in the
  // built image OCR PDF failed on it ("The OCR engine could not process this
  // file", container run 40154227317), while every sibling Indic pack read
  // its sample back. Tried again 2026-12-23: container.yml adds the pack to
  // a copy of the built image and reads a sample
  // (`worker:ocr-languages-proof --candidate pan`); that step is marked
  // failed (the job is not) the day Punjabi reads back, which is when it is
  // offered.
  { code: "tam", label: "Tamil" },
  { code: "tel", label: "Telugu" },
  { code: "msa", label: "Malay" },
  { code: "fil", label: "Filipino" },
  { code: "swa", label: "Swahili" },
  // Added 2026-12-23 (audit platform#7), each with its pack in the same
  // change: the eleven languages the audit named, and every other Debian pack
  // whose language about ten million people or more write (Afrikaans counts
  // its second-language writers; Bulgarian, Catalan and Serbian are the
  // borderline ones, near that figure). `worker:ocr-languages-proof` reads a
  // sentence in each back in the built image; one that fails there is
  // withdrawn as Punjabi was, never shipped with a note.
  { code: "ces", label: "Czech" },
  { code: "ron", label: "Romanian" },
  { code: "hun", label: "Hungarian" },
  { code: "dan", label: "Danish" },
  { code: "nor", label: "Norwegian" },
  { code: "fin", label: "Finnish" },
  { code: "cat", label: "Catalan" },
  { code: "bul", label: "Bulgarian" },
  { code: "srp", label: "Serbian (Cyrillic)" },
  { code: "aze", label: "Azerbaijani" },
  { code: "kaz", label: "Kazakh" },
  { code: "uzb", label: "Uzbek" },
  { code: "tgk", label: "Tajik" },
  { code: "kmr", label: "Kurdish (Kurmanji)" },
  { code: "pus", label: "Pashto" },
  { code: "snd", label: "Sindhi" },
  { code: "uig", label: "Uyghur" },
  { code: "asm", label: "Assamese" },
  { code: "ori", label: "Odia" },
  { code: "kan", label: "Kannada" },
  { code: "mal", label: "Malayalam" },
  { code: "sin", label: "Sinhala" },
  { code: "khm", label: "Khmer" },
  { code: "mya", label: "Burmese" },
  { code: "jav", label: "Javanese" },
  { code: "sun", label: "Sundanese" },
  { code: "ceb", label: "Cebuano" },
  { code: "amh", label: "Amharic" },
  { code: "yor", label: "Yoruba" },
  { code: "afr", label: "Afrikaans" },
  { code: "hat", label: "Haitian Creole" },
  // `satisfies` (not an annotation) keeps each `code` a literal type so `OcrLanguage`
  // can be derived from it, while still checking the shape of every entry.
] as const satisfies readonly {
  readonly code: string;
  readonly label: string;
}[];

/** Every supported language code, in menu order. */
export const OCR_LANGUAGE_CODES: readonly OcrLanguage[] = OCR_LANGUAGES.map(
  (language) => language.code,
);

const OCR_LANGUAGE_SET: ReadonlySet<string> = new Set(OCR_LANGUAGE_CODES);

/** The default recognition language when a request omits `languages`. */
export const DEFAULT_OCR_LANGUAGE: OcrLanguage = "eng";

/** Max language packs one job may combine (each pack adds real processing cost). */
export const MAX_OCR_LANGUAGES = 4;

/**
 * Files one OCR job reads. The native runner recognizes one document per run,
 * and the processor refuses more before it starts; the tool page states this
 * number. It is the OCR tool's own limit, NOT the platform's
 * `JOB_LIMITS.maxInputFiles` (20) — the page showed that one until 2026-09-27,
 * "up to 20 files" above an uploader that kept only the first.
 */
export const OCR_MAX_INPUT_FILES = 1;

/** True when `value` is a supported OCR language code. */
export function isOcrLanguage(value: unknown): value is OcrLanguage {
  return typeof value === "string" && OCR_LANGUAGE_SET.has(value);
}

/** Human label for a language code (falls back to the raw code). */
export function describeOcrLanguage(code: OcrLanguage): string {
  return (
    OCR_LANGUAGES.find((language) => language.code === code)?.label ?? code
  );
}

/**
 * What an OCR job should produce:
 *  - `searchable-pdf`: the original pages with an invisible, selectable text
 *    layer added underneath — the scan looks identical, but text is selectable.
 *  - `text`: a plain-text sidecar (`.txt`) of the recognized text only.
 *  - `both`: a searchable PDF plus the text sidecar.
 */
export type OcrOutputMode = "searchable-pdf" | "text" | "both";

/** A mode plus its human copy and the formats it yields, for menus and docs. */
export interface OcrOutputModeInfo {
  id: OcrOutputMode;
  label: string;
  description: string;
  /** Output formats this mode yields. */
  outputs: readonly string[];
}

export const OCR_OUTPUT_MODES: readonly OcrOutputModeInfo[] = [
  {
    id: "searchable-pdf",
    label: "Searchable PDF",
    description:
      "Add an invisible, selectable text layer under the original scan. It looks identical, but the text becomes selectable and searchable.",
    outputs: ["PDF"],
  },
  {
    id: "text",
    label: "Text sidecar",
    description: "Extract the recognized text into a plain .txt file.",
    outputs: ["TXT"],
  },
  {
    id: "both",
    label: "Searchable PDF + text",
    description: "Produce both a searchable PDF and a plain-text sidecar.",
    outputs: ["PDF", "TXT"],
  },
] as const;

const OCR_OUTPUT_MODE_SET: ReadonlySet<string> = new Set(
  OCR_OUTPUT_MODES.map((mode) => mode.id),
);

/** The default output when a request omits `outputMode`. */
export const DEFAULT_OCR_OUTPUT_MODE: OcrOutputMode = "searchable-pdf";

/** True when `value` is a supported output mode. */
export function isOcrOutputMode(value: unknown): value is OcrOutputMode {
  return typeof value === "string" && OCR_OUTPUT_MODE_SET.has(value);
}

/** The output formats a given mode yields. */
export function ocrOutputsForMode(mode: OcrOutputMode): readonly string[] {
  return (
    OCR_OUTPUT_MODES.find((entry) => entry.id === mode)?.outputs ?? ["PDF"]
  );
}

/** Validated, tool-specific OCR options parsed from a job request. */
export interface OcrOptions {
  /**
   * Recognition languages in priority order; between 1 and
   * {@link MAX_OCR_LANGUAGES}, de-duplicated, every entry from the allowlist.
   */
  languages: OcrLanguage[];
  /** What to produce (searchable PDF, text sidecar, or both). */
  outputMode: OcrOutputMode;
  /**
   * Recognize pages that already have OCR text again (OCRmyPDF
   * `--redo-ocr`) instead of keeping them as they are. Off by default. Which
   * old layers go is {@link REDO_OCR_LAYER_OUTCOMES}: every shape measured,
   * since the worker strips them before OCRmyPDF runs (until 2026-11-08 this
   * line promised to "Replace a PDF's existing OCR text layer" while the
   * layer OCRmyPDF itself adds was kept; then, for a day, that it was kept).
   *
   * With it off, a page that already carries text is kept exactly as it is
   * (`--skip-text`) and only the pages without text are recognized — so a
   * scanner's "searchable PDF", a scan with a typed cover page, or an office
   * export runs instead of aborting. Turning it on recognizes the pages with
   * hidden OCR text again. Before OCRmyPDF reads the PDF, the worker takes
   * out the invisible text it can remove safely from the page content and
   * the forms it draws (src/lib/workers/strip-invisible-text.ts, whose
   * docblock lists what it leaves), because OCRmyPDF's own
   * `--redo-ocr` removes only one shape and keeps the one it writes itself
   * (see {@link REDO_OCR_LAYER_OUTCOMES}; CHANGED 2026-11-08). Text typed
   * into the document itself is kept: only invisible text is taken out. It
   * never rasterizes a page (`--force-ocr` would, destroying vector
   * text). Image inputs have no text layer, so it does not apply to them.
   *
   * Replaced `skipTextPages` on 2026-09-27. That switch defaulted OFF and was
   * described as "re-recognize pages with text" — but off passed neither flag,
   * and OCRmyPDF aborts the whole job on the first page with text. The old field
   * is still accepted from older clients (see {@link parseOcrOptions}) and no
   * longer decides anything: skipping is the default, not an option.
   */
  redoOcr: boolean;
  /**
   * Straighten pages that were scanned at a slight angle before they are
   * recognized (OCRmyPDF `--deskew`). Off by default. Added 2026-11-01.
   *
   * What it does and does not do, each from OCRmyPDF rather than from hope:
   *  - it applies only to pages OCRmyPDF actually recognizes. With
   *    `--skip-text` (the default) a page that already has text is copied
   *    through untouched, so such a page is NOT straightened — this is for
   *    the scan case, pages with no text yet;
   *  - a straightened page is redrawn: OCRmyPDF rasterizes it, rotates the
   *    pixels, and the output page shows that new image instead of the
   *    original one, so it is not a lossless change;
   *  - it cannot be combined with {@link redoOcr}: OCRmyPDF rejects
   *    `--redo-ocr` with `--deskew` as a usage error, so
   *    {@link parseOcrOptions} refuses the pair (never trust the browser);
   *  - JPG and PNG inputs go to Tesseract directly, not OCRmyPDF, so it does
   *    not apply to them; the panel disables it for an image and the runner
   *    passes no flag to Tesseract.
   */
  deskew: boolean;
  /**
   * Turn pages that were scanned sideways or upside down the right way up
   * before they are recognized (OCRmyPDF `--rotate-pages`, at the threshold
   * `OCR_ROTATE_PAGES_THRESHOLD` in src/lib/workers/ocr-native.ts). Off by
   * default. Added 2026-11-01.
   *
   * What it does and does not do, each from OCRmyPDF rather than from hope:
   *  - the turn is a page rotation setting (`/Rotate`), not a redrawn
   *    picture: on its own it keeps the page's image as it was;
   *  - like {@link deskew}, it applies only to pages OCRmyPDF recognizes, so
   *    with `--skip-text` (the default) a page that already has text is
   *    copied through and is NOT turned;
   *  - a page with too little text to judge (one line, measured) is left
   *    as it is;
   *  - it is NOT refused with {@link redoOcr} or {@link deskew}: OCRmyPDF
   *    accepts both pairs, and `pnpm worker:ocr-rotate-proof` runs each one
   *    in the image and measures the page that comes out;
   *  - JPG and PNG inputs go to Tesseract directly, not OCRmyPDF, so it does
   *    not apply to them; the panel turns it off for an image and the runner
   *    passes no flag to Tesseract, whatever a job asks.
   */
  rotatePages: boolean;
  /**
   * The OWNER (permissions) password of a PDF that opens without a password
   * but carries its author's restrictions (competitor-audit backlog #11,
   * 2026-11-17). Absent unless the person typed one; never defaulted.
   *
   * With it, the worker checks that it IS the file's owner password, against
   * the file's own encryption dictionary (`src/lib/workers/ocr-owner-password.ts`):
   * a file that needs a password to open, a password that is not the owner's,
   * or none, never has its restrictions lifted. Only then does qpdf decrypt
   * the file, OCRmyPDF read it, and qpdf encrypt the searchable PDF again
   * with the same restrictions, the same owner password, no open password
   * and AES-256, which the worker reads back before it delivers anything.
   *
   * A password, so it is SEALED before the queue broker sees it (it is
   * parsed by `parsePassword`, which `sealed-options.chain.test.ts` reads to
   * derive the sealed fields), and never copied into a result, a log line
   * or an error message.
   */
  ownerPassword?: string;
  /**
   * Make a searchable copy of a DIGITALLY SIGNED PDF, whose signature then no
   * longer verifies (audit ocr-pdf#8). Absent unless the person ticked the
   * box: without it the processor refuses a signed PDF before it runs. It
   * changes nothing for an unsigned file, an image, or plain text output.
   */
  signedCopy?: true;
  /**
   * Read the text from a cleaned copy of each page (OCRmyPDF `--clean`,
   * which runs unpaper): "Clean up noisy scans" (audit ocr-pdf#7,
   * 2026-12-23). Absent unless ticked. `./ocr-clean` says why it is
   * `--clean` and not `--clean-final`.
   *
   *  - the page a reader gets is NOT changed: the cleaned copy is only what
   *    Tesseract reads;
   *  - like the other page choices it acts on the pages OCRmyPDF recognizes,
   *    so a page kept because it has text is not touched;
   *  - no pair is refused: OCRmyPDF accepts it with `--redo-ocr`,
   *    `--deskew` and `--rotate-pages`, and
   *    `pnpm worker:ocr-clean-proof` runs each pair in the image;
   *  - Tesseract alone has no such step, so a photo is put on a PDF page
   *    first ({@link ocrSendsPhotoAsPdf}).
   */
  cleanScan?: true;
}

/**
 * Why a job asking for both {@link OcrOptions.deskew} and
 * {@link OcrOptions.redoOcr} is refused. Names the panel's two controls.
 */
export const OCR_DESKEW_WITH_REDO_MESSAGE =
  "“Straighten crooked pages” cannot be combined with “Redo existing OCR”. Turn one of them off. Nothing was processed.";

/**
 * Which earlier hidden text layers “Redo existing OCR” takes away, by the
 * shape the layer is stored in — judged by the text a reader of the output
 * gets. Every row is "replaced": with Redo on, the worker's OCR runner first
 * takes the invisible text-showing operators it can safely remove out of
 * the PDF (src/lib/workers/strip-invisible-text.ts) and only then runs OCRmyPDF
 * `--redo-ocr`. MEASURED 2026-11-08 in a throwaway container of the live
 * worker image (OCRmyPDF 14.0.1), pdftotext of the output:
 *
 *  - `tesseract`: invisible text drawn in the page's own content, with text
 *    render mode 3 set INSIDE the `BT … ET` object — how Tesseract's PDF
 *    renderer writes its layer.
 *  - `ocrmypdf`: invisible text inside a Form XObject the page draws with
 *    `Do` — how OCRmyPDF 14 grafts every layer it adds, and so how OCR PDF
 *    saves a PDF's text. A real OCR PDF output read in Russian, redone in
 *    English, comes back with the English words alone.
 *  - `mode-before-text`: invisible text in the page's content whose render
 *    mode is set BEFORE `BT` (still in force, since `Tr` is graphics state).
 *
 * Only these three are measured, so the table is not "every hidden text":
 * {@link REDO_OCR_SCOPE} names the three and says other hidden text may be
 * kept, which the copy guard pins.
 *
 * CHANGED 2026-11-08: `ocrmypdf` and `mode-before-text` were "kept" — what
 * OCRmyPDF's `--redo-ocr` does on its own (`strip_invisible_text` in its
 * `_graft.py` walks the page content only, resets the mode at every `BT`,
 * and drops a text object only if `3 Tr` is inside it). That measurement is
 * `ENGINE_ALONE_OUTCOMES` in src/lib/workers/ocr-redo-proof.ts now.
 *
 * {@link REDO_OCR_SCOPE} says this table to the reader, and
 * `pnpm worker:ocr-redo-proof` checks every row against the image's real
 * OCRmyPDF — and, as its negative control, that OCRmyPDF WITHOUT the
 * pre-pass still keeps what `ENGINE_ALONE_OUTCOMES` says — so a change on
 * either side goes red there before the copy goes stale.
 */
export const REDO_OCR_LAYER_OUTCOMES = {
  tesseract: "replaced",
  ocrmypdf: "replaced",
  "mode-before-text": "replaced",
} as const satisfies Record<string, "replaced" | "kept">;
export type RedoOcrLayerShape = keyof typeof REDO_OCR_LAYER_OUTCOMES;

/**
 * Exactly what “Redo existing OCR” takes away — {@link REDO_OCR_LAYER_OUTCOMES}
 * in a reader's words. Shown in OCR PDF's panel, in the OCR-first panels
 * (PDF to Word and the other conversions), and in their FAQs. It names its
 * subject ("Redo …") rather than opening on "It", so it reads right wherever
 * it is placed (2026-11-08: in OCR PDF's FAQ an "It" sat after a sentence
 * about typed text).
 *
 * CHANGED 2026-11-08, twice. First it said "that text is removed and those
 * pages are recognised again", true of one shape of three and false of the
 * layer our own OCR PDF writes. Then (#290), until 2026-11-08's pre-pass,
 * it said exactly that: "A layer added by OCRmyPDF … is kept, and the new
 * text is added beside it. Other hidden text may be kept as well." Since
 * the worker strips every measured shape before OCRmyPDF runs, it says
 * those three are replaced.
 *
 * CHANGED 2026-11-08, a third time, before merge: the pre-pass's first draft
 * said Redo replaces the hidden text "whichever way it was stored … or
 * other hidden text". Review: one measured shape (`mode-before-text`)
 * licensed a claim about every shape, while the pre-pass leaves some hidden
 * text in place by design (clip-only mode 7, text a visible line is
 * positioned by, streams it cannot decode with certainty, annotation
 * appearances, files it cannot walk — its docblock lists them). So it
 * names the three shapes it measured, and says the rest may be kept.
 */
export const REDO_OCR_SCOPE =
  "Redo replaces earlier hidden text stored in any of three ways: text written the way Tesseract writes it, a layer added by OCRmyPDF (the engine our OCR PDF uses on PDFs), and text made invisible by a setting placed before the text block. Hidden text stored some other way may be kept.";

function invalid(message: string, field: string): ParseResult<never> {
  return {
    ok: false,
    error: apiError("invalid_request", message, [{ field, message }]),
  };
}

function unprocessable(message: string, field: string): ParseResult<never> {
  return {
    ok: false,
    error: apiError("unprocessable_entity", message, [{ field, message }]),
  };
}

/**
 * Parse the free-form `options` bag of an `ocr-pdf` job into typed, validated
 * options. Strict and honest: unknown languages, an empty language list, too
 * many languages, and unknown output modes are rejected with a field error —
 * never coerced or silently dropped. Mirrors `parseCompressionOptions`, and is
 * what the future OCR worker calls before it touches a file.
 */
export function parseOcrOptions(
  options: Record<string, unknown>,
): ParseResult<OcrOptions> {
  // ── languages ── accept a single code or an array; default to the base pack.
  const rawLanguages = options.languages;
  let candidates: unknown[];
  if (rawLanguages === undefined) {
    candidates = [DEFAULT_OCR_LANGUAGE];
  } else if (typeof rawLanguages === "string") {
    candidates = [rawLanguages];
  } else if (Array.isArray(rawLanguages)) {
    candidates = rawLanguages;
  } else {
    return invalid(
      "`options.languages` must be a language code or an array of codes.",
      "options.languages",
    );
  }

  if (candidates.length === 0) {
    return unprocessable(
      "At least one OCR language is required.",
      "options.languages",
    );
  }
  if (candidates.length > MAX_OCR_LANGUAGES) {
    return unprocessable(
      `Too many languages: choose at most ${MAX_OCR_LANGUAGES}.`,
      "options.languages",
    );
  }

  const languages: OcrLanguage[] = [];
  for (const candidate of candidates) {
    if (!isOcrLanguage(candidate)) {
      return unprocessable(
        `Unsupported OCR language: ${
          typeof candidate === "string" ? `"${candidate}"` : "non-string value"
        }.`,
        "options.languages",
      );
    }
    if (!languages.includes(candidate)) languages.push(candidate);
  }

  // ── outputMode ── default to a searchable PDF; reject anything unknown.
  const rawMode = options.outputMode ?? DEFAULT_OCR_OUTPUT_MODE;
  if (!isOcrOutputMode(rawMode)) {
    return invalid(
      '`options.outputMode` must be "searchable-pdf", "text", or "both".',
      "options.outputMode",
    );
  }

  // ── skipTextPages ── the retired switch. Still validated, because older
  // clients (a cached page, an API caller following the documented contract)
  // send it; a non-boolean stays a client error rather than being ignored. Its
  // value no longer decides anything — pages with text are always kept unless
  // `redoOcr` asks otherwise — so it is not carried into the options.
  const rawSkip = options.skipTextPages;
  if (rawSkip !== undefined && typeof rawSkip !== "boolean") {
    return invalid(
      "`options.skipTextPages` must be a boolean.",
      "options.skipTextPages",
    );
  }

  // ── redoOcr ── optional boolean; never coerce a truthy string.
  const rawRedo = options.redoOcr;
  let redoOcr = false;
  if (rawRedo !== undefined) {
    if (typeof rawRedo !== "boolean") {
      return invalid("`options.redoOcr` must be a boolean.", "options.redoOcr");
    }
    redoOcr = rawRedo;
  }

  // ── deskew ── optional boolean; never coerce a truthy string.
  const rawDeskew = options.deskew;
  let deskew = false;
  if (rawDeskew !== undefined) {
    if (typeof rawDeskew !== "boolean") {
      return invalid("`options.deskew` must be a boolean.", "options.deskew");
    }
    deskew = rawDeskew;
  }
  // OCRmyPDF treats `--redo-ocr` with `--deskew` as a usage error. Refused
  // here, final, with the reason — not passed on to fail inside the engine,
  // and not quietly resolved by dropping one of the two choices.
  if (deskew && redoOcr) {
    return unprocessable(OCR_DESKEW_WITH_REDO_MESSAGE, "options.deskew");
  }

  // ── rotatePages ── optional boolean; never coerce a truthy string. No pair
  // is refused: OCRmyPDF accepts it with --redo-ocr and with --deskew.
  const rawRotate = options.rotatePages;
  let rotatePages = false;
  if (rawRotate !== undefined) {
    if (typeof rawRotate !== "boolean") {
      return invalid(
        "`options.rotatePages` must be a boolean.",
        "options.rotatePages",
      );
    }
    rotatePages = rawRotate;
  }

  // ── ownerPassword ── optional; when present, the password rule every
  // password-carrying job shares. Never echoed in a message.
  let ownerPassword: string | undefined;
  if (options.ownerPassword !== undefined) {
    const owner = parsePassword(
      options.ownerPassword,
      "options.ownerPassword",
      "Owner password",
    );
    if (!owner.ok) return owner;
    ownerPassword = owner.value;
  }

  // ── signedCopy ── optional boolean; never coerce a truthy string.
  if (
    options.signedCopy !== undefined &&
    typeof options.signedCopy !== "boolean"
  ) {
    return invalid(
      "`options.signedCopy` must be a boolean.",
      "options.signedCopy",
    );
  }

  // ── cleanScan ── optional boolean; never coerce a truthy string. No pair
  // is refused: OCRmyPDF accepts --clean beside every other choice here.
  if (
    options.cleanScan !== undefined &&
    typeof options.cleanScan !== "boolean"
  ) {
    return invalid(
      "`options.cleanScan` must be a boolean.",
      "options.cleanScan",
    );
  }

  return {
    ok: true,
    value: {
      languages,
      outputMode: rawMode,
      redoOcr,
      deskew,
      rotatePages,
      ...(ownerPassword !== undefined ? { ownerPassword } : {}),
      ...(options.signedCopy === true ? { signedCopy: true as const } : {}),
      ...(options.cleanScan === true ? { cleanScan: true as const } : {}),
    },
  };
}

/**
 * Validated options for a `pdf-to-word` job. Here, beside the OCR contract,
 * because the one option it adds is "run OCR first", and its languages are
 * OCR's — the same allowlist, cap and messages, through {@link parseOcrOptions}.
 */
export interface PdfToWordOptions {
  /** Recognise text in scanned pages (OCR) before converting. Off by default. */
  ocr: boolean;
  /**
   * The OCR languages, when `ocr` is on; empty when it is off. Validated
   * exactly as an OCR PDF job's are.
   */
  languages: OcrLanguage[];
  /**
   * OCR PDF's page choices (since 2026-11-08, audit pdf-to-word#3): "Turn
   * pages upright", "Straighten crooked pages", "Redo existing OCR". False
   * when `ocr` is off; validated by {@link parseOcrOptions}, which refuses
   * Straighten with Redo.
   */
  rotatePages: boolean;
  deskew: boolean;
  redoOcr: boolean;
  /** "Clean up noisy scans" ({@link OcrOptions.cleanScan}), when ticked. */
  cleanScan?: true;
}

/** The OCR page choices an export job may carry beside `ocr: true`. */
const OCR_PAGE_CHOICES = [
  "rotatePages",
  "deskew",
  "redoOcr",
  "cleanScan",
] as const;

/**
 * The right-to-left scripts among the OCR languages. OCR PDF reads them in
 * order — its .txt and its searchable PDF's text layer both (the layer
 * comes back from poppler wrapped in bidi marks, which a first reading
 * mistook for disorder). PDF to Word does NOT: a DOCX made from that same
 * PDF carried each word's letters reversed and one per word, e.g.
 * «م و ی ل ا م ل ا ع ل ا ب ا ب ح ر م» for «مرحبا بالعالم اليوم»
 * (in-image proof, container run 40157223722).
 */
export const RTL_OCR_LANGUAGES: readonly OcrLanguage[] = [
  "ara",
  "heb",
  "fas",
  "urd",
  "pus",
  "snd",
  "uig",
];

/**
 * The OCR languages PDF to Word's OCR option accepts: every OCR PDF language
 * except the right-to-left ones. Until 2026-10-25 it was all of them, and
 * Arabic was offered here — the first in-image proof that read a DOCX back
 * found its words missing, so it was withdrawn, not left for a reader to
 * find. `pnpm worker:ocr-languages-proof` still runs each withdrawn sample
 * through the same export and FAILS the day its words come back in order,
 * so the withdrawal cannot outlive the defect unnoticed.
 */
export const PDF_TO_WORD_OCR_LANGUAGE_CODES: readonly OcrLanguage[] =
  OCR_LANGUAGE_CODES.filter((code) => !RTL_OCR_LANGUAGES.includes(code));

/**
 * Why a right-to-left language is refused by the PDF to Office exports' OCR
 * option (Word's since 2026-10-25; Excel and PowerPoint read the same list).
 */
export const PDF_TO_WORD_RTL_REFUSAL = `Right-to-left languages (${RTL_OCR_LANGUAGES.map(describeOcrLanguage).join(", ")}) are not available for OCR inside this tool: their words can come out of the conversion out of order. OCR PDF reads them in order.`;

/**
 * Parse the `options` bag of a `pdf-to-word` job. `{}` is today's job: no
 * OCR. `languages` without `ocr: true` is refused rather than ignored — a
 * caller who sent languages expected recognition to happen.
 */
export function parsePdfToWordOptions(
  options: Record<string, unknown>,
): ParseResult<PdfToWordOptions> {
  const raw = options.ocr;
  if (raw !== undefined && typeof raw !== "boolean") {
    return invalid("`options.ocr` must be a boolean.", "options.ocr");
  }
  const ocr = raw === true;
  if (!ocr) {
    for (const key of ["languages", ...OCR_PAGE_CHOICES] as const)
      if (options[key] !== undefined) {
        return invalid(
          `\`options.${key}\` applies only when \`options.ocr\` is true.`,
          `options.${key}`,
        );
      }
    return {
      ok: true,
      value: {
        ocr: false,
        languages: [],
        rotatePages: false,
        deskew: false,
        redoOcr: false,
      },
    };
  }
  const parsed = parseOcrOptions({
    languages: options.languages,
    rotatePages: options.rotatePages,
    deskew: options.deskew,
    redoOcr: options.redoOcr,
    cleanScan: options.cleanScan,
  });
  if (!parsed.ok) return parsed;
  if (
    parsed.value.languages.some(
      (code) => !PDF_TO_WORD_OCR_LANGUAGE_CODES.includes(code),
    )
  )
    return unprocessable(PDF_TO_WORD_RTL_REFUSAL, "options.languages");
  const { languages, rotatePages, deskew, redoOcr, cleanScan } = parsed.value;
  return {
    ok: true,
    value: {
      ocr: true,
      languages,
      rotatePages,
      deskew,
      redoOcr,
      ...(cleanScan ? { cleanScan } : {}),
    },
  };
}

/**
 * A short, human summary of a validated OCR request, e.g.
 * "English, Spanish → Searchable PDF + text". Pure; used by the tool UI so the
 * "what will happen" copy always matches the options that would be submitted.
 */
export function describeOcrRequest(options: OcrOptions): string {
  const languages = options.languages
    .map((code) => describeOcrLanguage(code))
    .join(", ");
  const mode =
    OCR_OUTPUT_MODES.find((entry) => entry.id === options.outputMode)?.label ??
    options.outputMode;
  return `${languages} → ${mode}`;
}

/**
 * The closed set of OCR engine FAMILIES a completed job may name to a client. A
 * client-facing engine is ALWAYS one of these families or {@link UNKNOWN_OCR_ENGINE}
 * — never a path, a version, or a stray token — so the field can identify what ran
 * without becoming a leak vector. The worker layer's `OCR_ENGINES` (the engines
 * a worker actually shells out to, in preference order) is this same array, so a
 * new engine family is added in exactly one place.
 */
export const OCR_ENGINE_FAMILIES = ["ocrmypdf", "tesseract"] as const;
export type OcrEngineFamily = (typeof OCR_ENGINE_FAMILIES)[number];

/** The family reported when the engine is not one of the known {@link OCR_ENGINE_FAMILIES}. */
export const UNKNOWN_OCR_ENGINE = "unknown";

const OCR_ENGINE_FAMILY_SET: ReadonlySet<string> = new Set(OCR_ENGINE_FAMILIES);

/**
 * Serializable, bounded metadata a COMPLETED OCR job attaches to its successful
 * result (populated by the secure worker's OCR processor from an ACTUAL run — see
 * `@/lib/workers/ocr-native`). Every field is either a hard fact of the run — which
 * engine family ran, what was produced, the validated language set — or a
 * COUNT/derived number. It NEVER carries recognized text, an input filename, an
 * object key, a temp path, a command path, or any secret, so it is safe to log,
 * persist, and return to a client.
 *
 * Honesty rules the {@link buildOcrResultMeta} builder enforces:
 *  - nullable fields are `null` when the value could not be safely determined — they
 *    are never fabricated (a backend that does not expose confidence reports `null`,
 *    it does not invent a number);
 *  - counts are coerced to bounded, non-negative integers;
 *  - the shape is schema-stable — it does not vary by engine or option.
 */
export interface OcrResultMeta {
  /** OCR engine family that did the work (short name only, e.g. "ocrmypdf"). Never a path or version. */
  engine: string;
  /** Validated, de-duplicated recognition languages (allowlist codes only). */
  languages: OcrLanguage[];
  /** What the job produced. */
  outputMode: OcrOutputMode;
  /** True when a searchable-PDF artifact was produced. */
  producedSearchablePdf: boolean;
  /** True when a plain-text sidecar artifact was produced. */
  producedTextSidecar: boolean;
  /** Page count of the searchable-PDF output when structurally determinable; `null` otherwise. */
  pageCount: number | null;
  /**
   * Character count of the text sidecar when it was produced and measured; `null`
   * otherwise. A COUNT ONLY — never the recognized text itself.
   */
  textCharacters: number | null;
  /**
   * Mean recognition confidence in [0, 1] ONLY when the backend reports it safely;
   * `null` otherwise.
   *
   * Populated for IMAGE inputs, where the runner drives Tesseract directly and can ask
   * it for a per-word TSV. It stays `null` for every PDF input: those go to OCRmyPDF,
   * which owns its own Tesseract sub-invocation and exposes no confidence, and neither
   * scraping its private temp dir nor re-OCRing the page just to score it is a trade
   * worth making. `null` means "not measured" and must be rendered as an absent row,
   * never as a dash or a zero.
   */
  meanConfidence: number | null;
  /**
   * Share of recognized words in [0, 1] scoring below
   * {@link OCR_LOW_CONFIDENCE_WORD_THRESHOLD}; `null` when not measured.
   *
   * Carried alongside the mean because the mean alone is a poor detector: a slightly
   * soft but correct scan lands in a tight cluster at a lower mean, while a run
   * against the wrong language produces a long low tail. The shape separates them;
   * the average hides it.
   */
  lowConfidenceWordRatio: number | null;
  /**
   * How many words the confidence figures were computed over; `null` when not
   * measured. Below a couple of dozen the other two numbers are noise, so a consumer
   * has to be able to tell a confident measurement from a thin one.
   */
  recognizedWords: number | null;
}

/**
 * Per-word confidence below which Tesseract's own output is treated as shaky. 60 (on
 * its native 0-100 scale) is the long-standing convention in the Tesseract ecosystem,
 * not a value derived from this product's corpus — which is exactly why it is used to
 * describe a distribution rather than to pass or fail a job.
 */
export const OCR_LOW_CONFIDENCE_WORD_THRESHOLD = 60;

/**
 * Fewest recognized words for which the confidence figures mean anything. Below this
 * a single misread word swings the average, so consumers must not draw a conclusion.
 */
export const OCR_MIN_WORDS_FOR_CONFIDENCE_ADVICE = 25;

/**
 * The most pixels (width × height) of a phone photo the OCR worker turns
 * upright itself (`workers/ocr-image`): decoding needs four bytes a pixel,
 * twice, in the worker's own process, before Tesseract's timeout applies. A
 * larger photo is read as stored, still on a bounded page. The same ceiling
 * the worker's page reader takes for one picture (`MAX_DECODED_IMAGE_PIXELS`,
 * pinned equal by `ocr-image.test.ts`); typed here, not imported, so this
 * browser-side module gains no import edge. The OCR page states it.
 */
export const OCR_IMAGE_MAX_TURN_PIXELS = 64_000_000;

/** Upper bound on a reported page count — keeps the metric bounded against pathological input. */
export const OCR_MAX_REPORTED_PAGES = 200_000;
/**
 * Upper bound on a reported character count. A sidecar can never exceed the worker's
 * output byte ceiling, and (for UTF-8) its character count can never exceed its byte
 * count, so this 2 GiB cap is a safe, tangible bound the count can never legitimately
 * pass — it only clamps a pathological/garbage value.
 */
export const OCR_MAX_REPORTED_CHARACTERS = 2 * 1024 * 1024 * 1024;

/** Raw facts a runner observes from an actual OCR run, before bounding/sanitization. */
export interface OcrResultMetaInput {
  /** Engine family name (a short token; sanitized defensively). */
  engine: string;
  languages: readonly OcrLanguage[];
  outputMode: OcrOutputMode;
  producedSearchablePdf: boolean;
  producedTextSidecar: boolean;
  /** Best-effort page count of the produced PDF; null/absent when not determinable. */
  pageCount?: number | null;
  /** Best-effort character count of the produced sidecar; null/absent when not measured. */
  textCharacters?: number | null;
  /** Backend-reported mean confidence in [0, 1]; null/absent when the backend has none. */
  meanConfidence?: number | null;
  /** Share of recognized words below the low-confidence threshold, in [0, 1]. */
  lowConfidenceWordRatio?: number | null;
  /** How many words the confidence figures were computed over. */
  recognizedWords?: number | null;
}

/** Coerce a raw metric to a bounded, non-negative integer in [0, max]; anything else ⇒ null. */
function boundedCount(
  value: number | null | undefined,
  max: number,
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    return null;
  return Math.min(Math.floor(value), max);
}

/** Reduce an engine name to a short, safe token so a stray path/text can never ride in as "engine". */
function sanitizeOcrEngineName(engine: string): string {
  const token = engine
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_+-]/g, "");
  return token.slice(0, 32) || "unknown";
}

/**
 * Collapse an engine name to the closed client-facing family set: it is reported
 * verbatim ONLY when it is EXACTLY a known {@link OCR_ENGINE_FAMILIES} member, and
 * otherwise becomes {@link UNKNOWN_OCR_ENGINE}. Exact-match (not prefix/substring)
 * so a versioned or decorated value — `ocrmypdf-16.4.0`, `ocrmypdfSECRET` — never
 * launders a fragment through as a "known" family; it honestly reads `unknown`.
 * Used at the client-facing persistence boundary (`sanitizeJobResults`), so the
 * engine a client ever sees can only be `ocrmypdf`, `tesseract`, or `unknown`.
 */
export function normalizeOcrEngineFamily(
  engine: string,
): OcrEngineFamily | typeof UNKNOWN_OCR_ENGINE {
  const token = sanitizeOcrEngineName(engine);
  return OCR_ENGINE_FAMILY_SET.has(token)
    ? (token as OcrEngineFamily)
    : UNKNOWN_OCR_ENGINE;
}

/**
 * Build the bounded, content-free {@link OcrResultMeta} a successful OCR run reports.
 * Pure and schema-stable: it sanitizes the engine name, filters languages to the
 * allowlist, coerces counts to bounded non-negative integers, and keeps a confidence
 * ONLY when it is a real number in [0, 1] — never inventing one. Counts that only make
 * sense for a produced artifact are nulled when that artifact was not produced (no PDF
 * ⇒ null pages; no sidecar ⇒ null characters), so the metadata can never imply an
 * output that does not exist.
 */
export function buildOcrResultMeta(input: OcrResultMetaInput): OcrResultMeta {
  const producedSearchablePdf = input.producedSearchablePdf === true;
  const producedTextSidecar = input.producedTextSidecar === true;

  const languages: OcrLanguage[] = [];
  for (const code of input.languages) {
    if (isOcrLanguage(code) && !languages.includes(code)) languages.push(code);
  }

  // A unit ratio, or null. Anything outside [0, 1] is a units bug — Tesseract reports
  // confidence on 0-100, and a silently-nulled 87.4 would put the field straight back
  // to invisible with no error and no failing test. The parser converts explicitly and
  // `ocr.test.ts` pins that conversion.
  const unitRatio = (value: unknown): number | null =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= 1
      ? value
      : null;

  const meanConfidence = unitRatio(input.meanConfidence);
  const lowConfidenceWordRatio = unitRatio(input.lowConfidenceWordRatio);

  return {
    engine: sanitizeOcrEngineName(input.engine),
    languages: languages.slice(0, MAX_OCR_LANGUAGES),
    outputMode: input.outputMode,
    producedSearchablePdf,
    producedTextSidecar,
    pageCount: producedSearchablePdf
      ? boundedCount(input.pageCount, OCR_MAX_REPORTED_PAGES)
      : null,
    textCharacters: producedTextSidecar
      ? boundedCount(input.textCharacters, OCR_MAX_REPORTED_CHARACTERS)
      : null,
    meanConfidence,
    lowConfidenceWordRatio,
    // Bounded like the other counts. A sidecar cannot hold more words than characters,
    // so the character ceiling is a safe upper bound here too.
    recognizedWords: boundedCount(
      input.recognizedWords ?? null,
      OCR_MAX_REPORTED_CHARACTERS,
    ),
  };
}

/**
 * PHOTOS GET THE PDF PATH WHEN IT IS ASKED FOR (audit ocr-pdf#2, 2026-11-22).
 * A JPG or PNG sent as it is goes to Tesseract, which has no straighten or
 * turn step, and no clean-up (`cleanScan`, 2026-12-23). With any of the three
 * ticked, the panel first puts the photo on a PDF page in the browser
 * (`@/lib/pdf/ocr-photo-pdf`) and sends that, so the worker's PDF path
 * applies them. Unticked, a photo goes as before (and keeps
 * its Confidence row, which only Tesseract reports).
 */
export function ocrSendsPhotoAsPdf(
  contentType: string,
  options: Pick<OcrOptions, "deskew" | "rotatePages" | "cleanScan">,
): boolean {
  return (
    contentType.toLowerCase().startsWith("image/") &&
    (options.deskew === true ||
      options.rotatePages === true ||
      options.cleanScan === true)
  );
}
