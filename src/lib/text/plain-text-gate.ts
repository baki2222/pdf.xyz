/**
 * Which files Text to PDF opens (audit wave 2, text-to-pdf#5).
 *
 * The gate was `type === "text/plain" || /\.(txt|text)$/`, so a .log — the
 * use the page itself names — was turned away whenever Windows gave it no
 * type, and so were .csv, .md, .json and source files that are nothing but
 * text. Two halves now, both held by `plain-text-gate.test.ts`:
 *
 *  - BY NAME ({@link textNameVerdict}): a name or type that names a catalogue
 *    format opens only when that format is in {@link TEXT_FORMATS}, which the
 *    test holds equal to Text to PDF's catalogue `accept` row over every
 *    format the tables know. The extensions in {@link OTHER_TEXT_EXTENSIONS}
 *    open by name and are offered in the picker; a name with no extension at
 *    all is "unknown", and left to the bytes; any other extension is not
 *    opened.
 *  - BY BYTES ({@link looksBinary}): a PNG, a PDF or a ZIP renamed .log is
 *    refused whatever its name. Text in UTF-8, UTF-16 or Windows-1252 — every
 *    encoding `decodeTextFile` reads — is not.
 *
 * A feature module of its own: Text to PDF's runner and batch import it, and
 * no first-load module does.
 */
import { formatOf, type FileFormat } from "@/lib/intent/formats";
import {
  EXTENSIONS_BY_FORMAT,
  normalizeFormatLabel,
} from "@/lib/jobs/mime-by-format";
import {
  extensionOf,
  normalizeContentType,
} from "@/lib/uploads/intake/families";
import { decodeTextBytes } from "./decode-text-file";

/** The catalogue formats that are plain text: Text to PDF's `accept` row. */
export const TEXT_FORMATS: readonly FileFormat[] = ["TXT", "MD", "CSV"];

/**
 * Plain-text extensions no catalogue format owns: logs, data and config
 * files, subtitles and source code. Opened by name, then checked by bytes.
 */
export const OTHER_TEXT_EXTENSIONS: readonly string[] = [
  "log",
  "tsv",
  "json",
  "xml",
  "yaml",
  "yml",
  "toml",
  "ini",
  "cfg",
  "conf",
  "properties",
  "srt",
  "vtt",
  "sql",
  "sh",
  "bat",
  "ps1",
  "py",
  "js",
  "mjs",
  "ts",
  "tsx",
  "jsx",
  "java",
  "kt",
  "c",
  "h",
  "cpp",
  "hpp",
  "cs",
  "go",
  "rs",
  "rb",
  "php",
  "swift",
  "css",
  "lua",
  "r",
];

/** Declared types that are text but name no catalogue format. */
const TEXT_TYPES = new Set(["application/json", "application/xml"]);

/** What a file's name and declared type say, before any byte is read. */
export type TextNameVerdict = "text" | "other" | "unknown";

export function textNameVerdict(file: {
  name: string;
  type?: string;
}): TextNameVerdict {
  const format = formatOf(file).format;
  if (format) return TEXT_FORMATS.includes(format) ? "text" : "other";
  const ext = extensionOf(file.name);
  if (ext !== null && OTHER_TEXT_EXTENSIONS.includes(ext)) return "text";
  const type = normalizeContentType(file.type ?? "");
  if (type !== null && (type.startsWith("text/") || TEXT_TYPES.has(type)))
    return "text";
  // An extension nothing here knows names some other kind of file (the
  // catalogue-derived sweeps' "a file nothing takes" is a text-filled .xyz);
  // only a name with NO extension (README, Makefile) is left to its bytes.
  return ext === null ? "unknown" : "other";
}

/**
 * The files the runner, the batch and a hand-off may open by name: anything
 * not named as another kind of file. The bytes decide the rest.
 */
export function isLikelyTextFile(file: {
  name: string;
  type?: string;
}): boolean {
  return textNameVerdict(file) !== "other";
}

/** The browse dialog's filter: every name the gate opens without a look. */
export const TEXT_PICKER_ACCEPT = [
  "text/plain",
  "text/markdown",
  "text/csv",
  ...[
    ...Object.entries(EXTENSIONS_BY_FORMAT)
      .filter(([label]) =>
        TEXT_FORMATS.includes(normalizeFormatLabel(label) as FileFormat),
      )
      .flatMap(([, exts]) => exts),
    ...OTHER_TEXT_EXTENSIONS,
  ]
    .filter((ext, i, all) => all.indexOf(ext) === i)
    .map((ext) => `.${ext}`),
].join(",");

/** How much of a file the byte check reads. */
export const SNIFF_HEAD_BYTES = 8192;

/** "RIFF", any 4-byte size, then the form type: a WAV, AVI or WebP. */
const riff = (form: string): readonly (number | null)[] => [
  0x52,
  0x49,
  0x46,
  0x46,
  null,
  null,
  null,
  null,
  ...[...form].map((c) => c.charCodeAt(0)),
];

/** Signatures of common binary files, at offset 0 (null: any byte). */
const MAGIC: readonly (readonly (number | null)[])[] = [
  riff("WAVE"),
  riff("AVI "),
  riff("WEBP"),
  [0x00, 0x01, 0x00, 0x00, 0x00], // TrueType font: its tables read as UTF-16
  [0x4f, 0x54, 0x54, 0x4f, 0x00], // OpenType font ("OTTO")
  [0x74, 0x74, 0x63, 0x66, 0x00], // font collection ("ttcf")
  [0x89, 0x50, 0x4e, 0x47], // PNG
  [0xff, 0xd8, 0xff], // JPEG
  [0x47, 0x49, 0x46, 0x38], // GIF
  [0x25, 0x50, 0x44, 0x46, 0x2d], // %PDF-
  [0x50, 0x4b, 0x03, 0x04], // ZIP, and every Office and EPUB file
  [0x1f, 0x8b], // gzip
  [0xd0, 0xcf, 0x11, 0xe0], // old Office
  [0x37, 0x7a, 0xbc, 0xaf], // 7z
  [0x7f, 0x45, 0x4c, 0x46], // ELF
];

/** Bytes below 0x20 that text holds: tab, LF, CR, form feed and ESC. */
const TEXT_CONTROLS = new Set([0x09, 0x0a, 0x0d, 0x0c, 0x1b]);

/**
 * Whether the start of a file is binary data rather than text: a known
 * binary signature, a NUL byte (when the file is not UTF-16), or more than a
 * sprinkling of control bytes.
 */
export function looksBinary(head: Uint8Array): boolean {
  // Signatures first: a WAV's quiet samples (one byte, then a NUL) read as
  // UTF-16, so the exemption below must not see a known binary (review of
  // lane w4: 7 of Windows' own .wav files passed as text).
  if (MAGIC.some((sig) => sig.every((b, i) => b === null || head[i] === b)))
    return true;
  const even = head.subarray(0, head.length & ~1);
  const basis = decodeTextBytes(even.length >= 4 ? even : head).basis;
  if (basis === "bom" || basis === "nul-pattern") return false;
  let controls = 0;
  for (const b of head) {
    if (b === 0) return true;
    if (b < 0x20 && !TEXT_CONTROLS.has(b)) controls++;
  }
  return controls > Math.max(4, head.length * 0.02);
}

/**
 * Why a file was refused: named as another kind of file, or its bytes are
 * not text. The sentences a reader sees are the runner's
 * (`runner/text-file-reasons.ts`), where the copy guards read them.
 */
export type PlainTextVerdict =
  { ok: true } | { ok: false; why: "not-text" | "binary" };

/** The bytes half alone, for a file already let through by name. */
export async function headLooksBinary(file: Blob): Promise<boolean> {
  return looksBinary(
    new Uint8Array(await file.slice(0, SNIFF_HEAD_BYTES).arrayBuffer()),
  );
}

/** The whole gate: the name first, then the first {@link SNIFF_HEAD_BYTES}. */
export async function plainTextVerdict(file: File): Promise<PlainTextVerdict> {
  if (!isLikelyTextFile(file)) return { ok: false, why: "not-text" };
  return (await headLooksBinary(file))
    ? { ok: false, why: "binary" }
    : { ok: true };
}
