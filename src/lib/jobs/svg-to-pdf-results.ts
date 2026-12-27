/**
 * Client-facing result metadata for `svg-to-pdf`: for each page, its size and
 * what of the drawing is not on it. File, link and font names come from the
 * visitor's own files, so they are cut short, cleaned of control characters
 * and limited in number here, once, for the worker and the reader alike.
 *
 * Imported by `./results` (the sanitizer) and by the panel; the sentences
 * built from it live beside the panel.
 */
import { MAX_DRAWINGS } from "./svg-to-pdf-options";

export const LINK_KINDS = [
  "pictures",
  "drawings",
  "stylesheets",
  "pages",
] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

export const MAX_NAMES_LISTED = 5;
const MAX_NAME_CHARS = 60;

/** Things the file only links to, so they are not on the page. */
export interface MissingLinks {
  count: number;
  /** The first few, by the last part of their address alone. */
  names: string[];
}

export interface DrawingReport {
  /** The page in the PDF, in points. */
  width: number;
  height: number;
  /**
   * Percent of its own size it is drawn at, when that is not 100 and the
   * visitor did not ask for it: too large for a PDF page, or for the paper.
   */
  shrunkTo?: number;
  links?: Partial<Record<LinkKind, MissingLinks>>;
  /** Fonts our server does not have, and the font used instead. */
  fonts?: { wanted: string; used: string }[];
  /** More replaced fonts than are listed. */
  moreFonts?: number;
  /**
   * The program that made it counts this many px to an inch, and it was
   * printed at 96: its page is smaller than it was drawn.
   */
  density?: 72 | 90;
  /** A shadow or another filter lies over text, so that text is a picture. */
  textInEffects?: true;
  /** Bengali, Hindi and the like: it looks right and is copied wrong. */
  joinedLetters?: true;
  /** A repeated pattern was printed as a picture. */
  patterns?: true;
  /** It moves; the page holds one still. */
  animated?: true;
  /** It holds a script, which was not run. */
  scripted?: true;
}

export interface SvgToPdfResultMeta {
  drawings: DrawingReport[];
}

const count = (value: unknown): number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : 0;

const points = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value * 100) / 100
    : 0;

/** A name from a file, fit to be shown: one line, no control characters. */
export function shownName(value: unknown): string {
  if (typeof value !== "string") return "";
  const clean = value
    .slice(0, 400)
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\s]+/gu, " ")
    .trim();
  const letters = [...clean];
  return letters.length > MAX_NAME_CHARS
    ? `${letters.slice(0, MAX_NAME_CHARS - 1).join("")}…`
    : clean;
}

const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? (value as unknown[]) : [];

function links(raw: unknown): DrawingReport["links"] {
  const out: Partial<Record<LinkKind, MissingLinks>> = {};
  for (const kind of LINK_KINDS) {
    const one = (raw as Partial<Record<LinkKind, MissingLinks>> | undefined)?.[
      kind
    ];
    const n = count(one?.count);
    if (n > 0)
      out[kind] = {
        count: n,
        names: list(one?.names)
          .slice(0, MAX_NAMES_LISTED)
          .map(shownName)
          .filter(Boolean),
      };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function drawing(raw: Partial<DrawingReport>): DrawingReport {
  const missing = links(raw.links);
  const all = list(raw.fonts) as { wanted?: unknown; used?: unknown }[];
  const fonts = all
    .slice(0, MAX_NAMES_LISTED)
    .map((f) => ({ wanted: shownName(f?.wanted), used: shownName(f?.used) }))
    .filter((f) => f.wanted && f.used);
  const more =
    count(raw.moreFonts) + Math.max(0, all.length - MAX_NAMES_LISTED);
  const shrunk = points(raw.shrunkTo);
  return {
    width: points(raw.width),
    height: points(raw.height),
    ...(shrunk > 0 && shrunk < 100 ? { shrunkTo: shrunk } : {}),
    ...(missing ? { links: missing } : {}),
    ...(fonts.length > 0 ? { fonts } : {}),
    ...(more > 0 ? { moreFonts: more } : {}),
    ...(raw.density === 72 || raw.density === 90
      ? { density: raw.density }
      : {}),
    ...(raw.textInEffects === true ? { textInEffects: true as const } : {}),
    ...(raw.joinedLetters === true ? { joinedLetters: true as const } : {}),
    ...(raw.patterns === true ? { patterns: true as const } : {}),
    ...(raw.animated === true ? { animated: true as const } : {}),
    ...(raw.scripted === true ? { scripted: true as const } : {}),
  };
}

export function isSvgToPdfResultMeta(
  value: unknown,
): value is SvgToPdfResultMeta {
  return (
    !!value &&
    typeof value === "object" &&
    Array.isArray((value as SvgToPdfResultMeta).drawings)
  );
}

/** Re-bound an untrusted block. */
export function buildSvgToPdfResultMeta(
  raw: SvgToPdfResultMeta,
): SvgToPdfResultMeta {
  return {
    drawings: list(raw.drawings)
      .slice(0, MAX_DRAWINGS)
      .map((d) => drawing((d ?? {}) as Partial<DrawingReport>)),
  };
}
