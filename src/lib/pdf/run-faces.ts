/**
 * Text drawn in more than one face, for Text to PDF and Markdown to PDF.
 *
 * `embedDrawingFont` gives one face that draws ALL of a text or refuses, and
 * until 2026-12-28 both tools handed it the whole document: one emoji in a
 * chat stopped the conversion, and so did Chinese beside Bengali. Here a line
 * is cut into runs, each drawn by a face that has its letters, and a
 * character none of them has leaves an empty box and is counted for the
 * result to name.
 *
 * Loaded only for a text the built-in faces cannot draw, so a page that turns
 * English notes into a PDF never fetches it.
 */
import type {
  PDFDocument,
  PDFFont,
  PDFPage,
  PDFPageDrawTextOptions,
} from "pdf-lib";
import { loadPdfLib } from "./pdf-lib";
import {
  FONT_PACKS,
  isSignalCodePoint,
  unsupportedScriptFor,
  type FontPack,
  type StandardFace,
} from "./font-packs";
import { candidatePacks, loadCoverage, packCovers } from "./font-coverage";
import { embedDrawingFont, embedFaceIfDrawable } from "./unicode-font";
import { isWinAnsiEncodable } from "./winansi";
import { fontStep } from "./load-run-faces";
import { wrapTextLine, type RunFont } from "./text-wrap";

/** Which characters a box stands for, with how many of each. */
export type Undrawn = Map<string, number>;

/** A box: as wide as a letter of the monospace faces, so columns stay put. */
const BOX_WIDTH = 0.6;

/** `null` is the built-in face, "box" the stand-in. */
type Face = FontPack | null | "box";
interface Run {
  text: string;
  face: Face;
}

type Coverage = Awaited<ReturnType<typeof loadCoverage>>;

/**
 * What a reader counts as one character: a flag, an emoji with its skin tone
 * or joined parts, a keycap, else a letter with its marks.
 */
const CLUSTER =
  /\p{RI}{2}|(?:\p{ExtPict}|[0-9#*](?=\uFE0F?\u20E3))(?:[\uFE0E\uFE0F\u20E3]|\p{EMod}|[\u{E0020}-\u{E007F}]|\u200D\p{ExtPict})*|[^\p{M}]\p{M}*|\p{M}+/gsu;
/** Marks that only choose between two looks of a sign, and draw nothing. */
const SELECTOR = /^[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]$/u;
/** Characters with no shape of their own: joiners, direction marks. */
const INVISIBLE = /^\p{Cf}$/u;
const LETTER = /[\p{L}\p{M}\p{N}]/u;
const SIGN = /[\p{P}\p{S}]/u;

const code = (ch: string) => ch.codePointAt(0)!;
const builtIn = (ch: string) => isWinAnsiEncodable(code(ch));

/** Not a character at all: half of a pair, or a value Unicode keeps empty. */
function invalid(cp: number): boolean {
  return (
    (cp >= 0xd800 && cp <= 0xdfff) ||
    (cp >= 0xfdd0 && cp <= 0xfdef) ||
    (cp & 0xfffe) === 0xfffe
  );
}

/** Whether `pack` may draw `ch` where `face` was asked for. */
function packDraws(
  coverage: Coverage,
  blocked: ReadonlySet<string>,
  pack: FontPack,
  ch: string,
  face: StandardFace,
): boolean {
  return (
    !invalid(code(ch)) &&
    // A sign looks the same in the monospace face, and that is a 145 KB
    // download where the next face with an arrow is 5 MB. Letters do not.
    (pack.role === "script" || face === "mono" || SIGN.test(ch)) &&
    !blocked.has(`${pack.id}:${ch}`) &&
    packCovers(coverage, pack, code(ch))
  );
}

/**
 * The packs to fetch for `chars`: the set that draws every one of them with
 * the fewest packs that are not at home in this text, then the fewest bytes.
 * Han alone is Chinese and Han beside kana is Japanese, as `candidatePacks`
 * has it.
 */
function packsToFetch(
  chars: readonly string[],
  face: StandardFace,
  draws: (pack: FontPack, ch: string) => boolean,
): FontPack[] {
  const masks = new Set(
    chars.map((ch) =>
      FONT_PACKS.reduce((m, pack, i) => m | (draws(pack, ch) ? 1 << i : 0), 0),
    ),
  );
  masks.delete(0);
  if (masks.size === 0) return [];
  const away = FONT_PACKS.map(
    (pack) =>
      !(pack.role === "monospace" && face === "mono") &&
      !chars.some((ch) => isSignalCodePoint(pack, code(ch))),
  );
  let best: { set: number; away: number; bytes: number } | null = null;
  for (let set = 1; set < 1 << FONT_PACKS.length; set++) {
    if ([...masks].some((mask) => (mask & set) === 0)) continue;
    const chosen = FONT_PACKS.filter((_, i) => set & (1 << i));
    const next = {
      set,
      away: away.filter((is, i) => is && set & (1 << i)).length,
      bytes: chosen.reduce((sum, pack) => sum + pack.bytes, 0),
    };
    if (
      !best ||
      next.away < best.away ||
      (next.away === best.away && next.bytes < best.bytes)
    )
      best = next;
  }
  return FONT_PACKS.filter((_, i) => best!.set & (1 << i));
}

/** How a cluster nothing here draws is named to a reader. */
function nameOf(cluster: string): string {
  const cp = code(cluster);
  const script = unsupportedScriptFor(cp);
  if (script && script.name !== "emoji") return `${script.name} letters`;
  if (invalid(cp) || /^[\p{C}\p{Z}\p{M}]/u.test(cluster))
    return `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
  return cluster;
}

/** One asked-for face, and the packs that fill in for it. */
class Splitter {
  constructor(
    private readonly packs: readonly FontPack[],
    /** The one pack for the whole text, or null to keep the built-in face. */
    private readonly whole: FontPack | null,
    private readonly draws: (pack: FontPack, ch: string) => boolean,
    private readonly drawable: (ch: string) => boolean,
  ) {}

  private readonly seen = new Map<string, Run[]>();

  /** Whether `pack` draws all of `chars` that have a shape. */
  private fits(pack: FontPack, chars: readonly string[]): boolean {
    return chars.every((ch) => this.draws(pack, ch) || INVISIBLE.test(ch));
  }

  private inPack(pack: FontPack, chars: readonly string[]): Run[] {
    return [
      { text: chars.filter((ch) => this.draws(pack, ch)).join(""), face: pack },
    ];
  }

  /** `text` cut into runs, left to right; joined they are what is drawn. */
  split(text: string, onBox?: (cluster: string) => void): Run[] {
    const out: Run[] = [];
    const add = (run: Run) => {
      const last = out.at(-1);
      if (last && last.face === run.face && run.face !== "box")
        last.text += run.text;
      else out.push({ ...run });
    };
    for (const part of text.split(/([ \t\r\n]+)/)) {
      if (!part) continue;
      if (/^[ \t\r\n]/.test(part)) {
        add({ text: part.replace(/[\t\r\n]/g, " "), face: this.whole });
        continue;
      }
      let runs = onBox ? undefined : this.seen.get(part);
      if (!runs) {
        runs = this.word(part, onBox);
        if (part.length <= 40) this.seen.set(part, runs);
      }
      runs.forEach(add);
    }
    return out;
  }

  private word(word: string, onBox?: (cluster: string) => void): Run[] {
    if (!this.whole && /^[!-~]+$/.test(word))
      return [{ text: word, face: null }];
    const out: Run[] = [];
    let piece = "";
    const flush = () => {
      if (piece) out.push(...this.piece(piece));
      piece = "";
    };
    for (const cluster of word.match(CLUSTER) ?? []) {
      const picture = /^(?:\p{RI}|\p{ExtPict})/u.test(cluster);
      const kept = [...cluster].filter((ch) =>
        SELECTOR.test(ch)
          ? !picture && this.drawable(ch)
          : this.drawable(ch) || !INVISIBLE.test(ch),
      );
      if (
        (picture && kept.length > 1) ||
        kept.some((ch) => !this.drawable(ch))
      ) {
        // A picture made of parts is one picture; a letter keeps what it can.
        const base = picture ? "" : kept.filter(this.drawable).join("");
        piece += base;
        flush();
        out.push({ text: "", face: "box" });
        onBox?.(cluster);
      } else piece += kept.join("");
    }
    flush();
    return out;
  }

  /** A stretch of a word every character of which some face here has. */
  private piece(text: string): Run[] {
    const chars = [...text];
    if (this.whole && this.fits(this.whole, chars))
      return this.inPack(this.whole, chars);
    if (chars.every(builtIn)) return [{ text, face: null }];
    const foreign = chars.filter((ch) => !builtIn(ch));
    // One letter the built-in face lacks takes its word along, so "Łódź" is
    // not set in two faces. A sign is not part of a word: "a→b" keeps its a.
    if (foreign.some((ch) => LETTER.test(ch))) {
      const all = this.packs
        .filter((pack) => this.fits(pack, chars))
        .sort((a, b) => this.away(a, foreign) - this.away(b, foreign));
      if (all[0]) return this.inPack(all[0], chars);
    }
    const out: Run[] = [];
    for (const ch of chars) {
      const last = out.at(-1);
      const lastPack = last?.face as FontPack | null | undefined;
      let face: FontPack | null = null;
      if (lastPack && /[\p{M}\p{Cf}]/u.test(ch) && this.draws(lastPack, ch))
        face = lastPack;
      else if (!builtIn(ch))
        face =
          this.packs
            .filter((pack) => this.draws(pack, ch))
            .sort((a, b) => this.away(a, [ch]) - this.away(b, [ch]))[0] ?? null;
      const shown = face || builtIn(ch) ? ch : INVISIBLE.test(ch) ? "" : " ";
      if (last && last.face === face) last.text += shown;
      else out.push({ text: shown, face });
    }
    return out;
  }

  private away(pack: FontPack, chars: readonly string[]): number {
    return chars.some((ch) => isSignalCodePoint(pack, code(ch))) ? 0 : 1;
  }
}

/** The faces of one asked-for face, measured and drawn run by run. */
function runFont(
  splitter: Splitter,
  standard: PDFFont,
  fonts: ReadonlyMap<string, PDFFont>,
  rgb: (typeof import("pdf-lib"))["rgb"],
  /** Told each word drawn, with whether a pack drew letters of it. */
  onWord?: (word: string) => void,
): RunFont {
  const fontOf = (face: FontPack | null) =>
    face ? fonts.get(face.id)! : standard;
  const width = (run: Run, size: number) =>
    run.face === "box"
      ? BOX_WIDTH * size
      : fontOf(run.face).widthOfTextAtSize(run.text, size);
  const widthOfTextAtSize = (text: string, size: number) =>
    splitter.split(text).reduce((sum, run) => sum + width(run, size), 0);
  const drawRuns = (
    page: PDFPage,
    text: string,
    options: PDFPageDrawTextOptions,
  ) => {
    const { maxWidth, ...line } = options;
    const size = options.size ?? 12;
    const y = options.y ?? 0;
    if (maxWidth !== undefined) {
      // Under each other as `drawText` sets them, 24 pt apart.
      wrapTextLine(text, font, maxWidth, size).forEach((part, i) =>
        drawRuns(page, part, {
          ...line,
          y: y - i * (options.lineHeight ?? 24),
        }),
      );
      return;
    }
    let x = options.x ?? 0;
    if (onWord)
      for (const word of text.split(/\s+/))
        if (
          splitter
            .split(word)
            .some(
              (run) => run.face && LETTER.test(run.text) && run.face !== "box",
            )
        )
          onWord(word);
    for (const run of splitter.split(text)) {
      if (run.face === "box") {
        page.drawRectangle({
          x: x + size * 0.08,
          y,
          width: size * (BOX_WIDTH - 0.16),
          height: size * 0.66,
          borderWidth: size * 0.05,
          borderColor: options.color ?? rgb(0, 0, 0),
        });
      } else {
        page.drawText(run.text, { ...options, x, font: fontOf(run.face) });
      }
      x += width(run, size);
    }
  };
  const font: RunFont = { widthOfTextAtSize, drawRuns };
  return font;
}

/** One face a tool asks for, and every text it will draw in it. */
export interface AskedFace {
  face: StandardFace;
  texts: readonly string[];
  /** Off where another entry's texts already count these characters. */
  count?: boolean;
  /**
   * Choose word by word and keep the built-in face for what it draws, so one
   * arrow does not cost a document its bold (2026-12-28). A regular face
   * still sets the whole text in one pack once the text has letters it lacks:
   * a Polish paragraph in two typefaces reads badly, and loses nothing in
   * one. Code does the same where the pack is monospaced too.
   */
  byWord?: boolean;
}

/** Whether `pack` should set every text of `face`, built-in letters too. */
function setsWhole(
  face: StandardFace,
  foreign: readonly string[],
  pack: FontPack,
) {
  if (face === "mono") return pack.role === "monospace";
  return (
    !/bold|oblique|italic/.test(face) && foreign.some((ch) => LETTER.test(ch))
  );
}

/**
 * A font per asked-for face, each able to draw all of its texts. `undrawn`
 * is added to: what a box stands for, and how many there are. `regular` is
 * added to as the fonts draw: each word asked for in bold or italic that has
 * letters only a regular pack has.
 */
export async function embedRunFonts(
  doc: PDFDocument,
  asked: readonly AskedFace[],
  undrawn: Undrawn,
  regular?: Set<string>,
): Promise<RunFont[]> {
  const coverage = await fontStep(
    loadCoverage,
    "The table of which fonts can draw this text",
  );
  const { rgb } = await loadPdfLib();
  const out: RunFont[] = [];
  for (const { face, texts, count = true, byWord } of asked) {
    // Characters a face has in its table and no shape for once it is asked.
    const blocked = new Set<string>();
    const distinct = [...new Set(texts.join(""))];
    for (;;) {
      const known = new Map<string, readonly FontPack[]>();
      const packsWith = (ch: string) => {
        let packs = known.get(ch);
        if (!packs) {
          packs = FONT_PACKS.filter((pack) =>
            packDraws(coverage, blocked, pack, ch, face),
          );
          known.set(ch, packs);
        }
        return packs;
      };
      const draws = (pack: FontPack, ch: string) =>
        packsWith(ch).includes(pack);
      const drawable = (ch: string) => builtIn(ch) || packsWith(ch).length > 0;
      const foreign = distinct.filter(
        (ch) => !builtIn(ch) && drawable(ch) && !/[\p{Cf}\p{Z}\s]/u.test(ch),
      );
      const shaped = distinct.filter(
        (ch) => drawable(ch) && !/[\p{Cf}\s]/u.test(ch),
      );
      const one =
        foreign.length === 0
          ? null
          : (candidatePacks(coverage, shaped.join(""), face).find((pack) =>
              shaped.every((ch) => draws(pack, ch)),
            ) ?? null);
      const whole =
        one && byWord && !setsWhole(face, foreign, one) ? null : one;
      const packs = whole ? [whole] : packsToFetch(foreign, face, draws);
      const splitter = new Splitter(packs, whole, draws, drawable);
      const boxes: string[] = [];
      const byPack = new Map<FontPack, Set<string>>();
      for (const text of texts)
        for (const run of splitter.split(text, (c) => boxes.push(c)))
          if (run.face && run.face !== "box")
            byPack.set(
              run.face,
              (byPack.get(run.face) ?? new Set()).add(run.text),
            );
      const fonts = new Map<string, PDFFont>();
      let again = false;
      for (const [pack, runs] of byPack) {
        const font = await embedFaceIfDrawable(doc, pack, [...runs]);
        if (font) fonts.set(pack.id, font);
        else {
          again = true;
          await block(doc, pack, [...runs], blocked);
        }
      }
      if (again) continue;
      for (const cluster of count ? boxes : []) {
        const name = nameOf(cluster);
        undrawn.set(name, (undrawn.get(name) ?? 0) + 1);
      }
      // A built-in face is written into the file only where it is drawn with.
      const standard = whole
        ? fonts.get(whole.id)!
        : await embedDrawingFont(doc, [], face);
      const styled = /bold|oblique|italic/.test(face);
      out.push(
        runFont(
          splitter,
          standard,
          fonts,
          rgb,
          regular && styled ? (word) => regular.add(bare(word)) : undefined,
        ),
      );
      break;
    }
  }
  return out;
}

/** Mark what `pack` cannot shape in `texts`, so the next plan leaves it out. */
async function block(
  doc: PDFDocument,
  pack: FontPack,
  texts: readonly string[],
  blocked: Set<string>,
): Promise<void> {
  const before = blocked.size;
  for (const ch of new Set(texts.join("")))
    if (!(await embedFaceIfDrawable(doc, pack, [ch])))
      blocked.add(`${pack.id}:${ch}`);
  if (blocked.size > before) return;
  // Each letter alone has a shape and together they do not: leave them all.
  for (const ch of new Set(texts.join(""))) blocked.add(`${pack.id}:${ch}`);
}

/** A word without the punctuation round it, short enough to name. */
function bare(word: string): string {
  const chars = [
    ...word.replace(/^[^\p{L}\p{M}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, ""),
  ];
  return chars.length > 24 ? `${chars.slice(0, 24).join("")}…` : chars.join("");
}

/** The sentence naming the words {@link embedRunFonts} drew in regular. */
export function regularNote(words: ReadonlySet<string>): string | null {
  if (words.size === 0) return null;
  const more = words.size - NAMED;
  const list = `${[...words].slice(0, NAMED).join(", ")}${more > 0 ? ` and ${more.toLocaleString("en-US")} more` : ""}`;
  return words.size === 1
    ? `1 word prints without its bold or italic, because our fonts have only regular letters for it: ${list}.`
    : `${words.size.toLocaleString("en-US")} different words print without their bold or italic, because our fonts have only regular letters for them: ${list}.`;
}

/** At most this many characters are named; the rest are counted. */
const NAMED = 8;

/** The sentence under the result, or null when everything was drawn. */
export function undrawnNote(undrawn: Undrawn): string | null {
  const total = [...undrawn.values()].reduce((sum, n) => sum + n, 0);
  if (total === 0) return null;
  const names = [...undrawn].map(([name, n]) =>
    n === 1 ? name : `${name} (${n.toLocaleString("en-US")})`,
  );
  const more = names.length - NAMED;
  const list = `${names.slice(0, NAMED).join(", ")}${more > 0 ? ` and ${more.toLocaleString("en-US")} more` : ""}`;
  return total === 1
    ? `1 character has no shape in our fonts, so the PDF shows an empty box in its place: ${list}.`
    : `${total.toLocaleString("en-US")} characters have no shape in our fonts, so the PDF shows an empty box in place of each: ${list}.`;
}
