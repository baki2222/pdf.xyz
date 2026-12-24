/**
 * One glyph for one written letter, whatever it was put together from.
 *
 * A PDF font draws glyph after glyph at each glyph's own width, and pdf-lib
 * hands it glyph ids and nothing else. The shaper says more: a part of a
 * joined Bengali letter is moved left, raised or lowered, or takes no room.
 * All of that was dropped, so parts landed under the wrong letter; and since
 * `/ToUnicode` can only name one glyph at a time, a joined word was copied
 * back in drawn order with letters lost or doubled (seen 2026-12-23, in every
 * tool that draws text except Fill Forms).
 *
 * Here a letter whose parts are moved, or do not read back as it was typed,
 * becomes ONE glyph: a TrueType composite of its parts at the shaper's
 * offsets. Glyphs that draw nothing may follow it, to name the rest of the
 * letter's characters (see {@link SPELLED}); together they are as wide as the
 * shaper's advance and stand for exactly what was typed. They are made in the
 * subset that is embedded, and `layout()` answers with them, so pdf-lib
 * encodes, measures and maps them like any other glyph and no tool has to know.
 *
 * WHY NOT the operators (`TJ`, `Ts`, `/ActualText`), which are the usual way:
 *  - pdf-lib writes the text operand without the font size, and `Ts` needs it;
 *  - several tools put `encodeText`'s hex into streams of their own, and read
 *    streams back; the hex stays one plain string;
 *  - nothing is left to restore after the text, and no marked content has to
 *    be balanced or fitted into a tagged page;
 *  - pdf.js (Firefox, many web viewers) ignores `/ActualText`. Every reader
 *    uses `/ToUnicode`.
 *
 * What still holds: the first glyph of a joined letter draws all of it.
 * Redaction knows, and takes such a letter whole (`allLetters`). A
 * reader cannot mark half a conjunct, and an editor that types with this font
 * character by character gets the whole one (Edit PDF does not: see
 * `ONE_SHAPE_PER_LETTER` in `./editor/content-edit`, which keeps such letters
 * out of the characters a page's own font is offered for).
 */
import type { FontkitFont, FontkitGlyph, FontkitRun } from "fontkit";

type Position = FontkitRun["positions"][number];
export interface Box {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}
/** What a fontkit glyph has beyond the shared declaration, as read here. */
type RawGlyph = FontkitGlyph & { readonly cbox: Box };
type Path = FontkitGlyph["path"] & { translate(x: number, y: number): Path };

interface Part {
  readonly glyph: RawGlyph;
  readonly dx: number;
  readonly dy: number;
}

/** Ids of joined glyphs start past the last id a TrueType font can have. */
const FIRST_ID = 0x10000;

/** The joined glyphs of ONE font, whose ids have to differ from each other. */
export type JoinedGlyphs = Map<string, JoinedGlyph>;

class JoinedGlyph implements FontkitGlyph {
  readonly codePoints: number[];
  constructor(
    readonly id: number,
    text: string,
    /** Only the parts with an outline: a space or a joiner draws nothing. */
    readonly parts: readonly Part[],
    readonly advanceWidth: number,
  ) {
    this.codePoints = [...text].map((c) => c.codePointAt(0)!);
  }

  get path(): FontkitGlyph["path"] {
    const moved = this.parts.map(({ glyph, dx, dy }) =>
      (glyph.path as Path).translate(dx, dy),
    );
    const [whole, ...rest] = moved;
    if (!whole) return { commands: [], bbox: this.bbox as never };
    for (const { commands } of rest) whole.commands.push(...commands);
    return whole;
  }

  /** All of its points; endless and inside out when it draws nothing. */
  get bbox(): Box {
    const at = (pick: (box: Box) => number, add: "dx" | "dy") =>
      this.parts.map((part) => pick(part.glyph.cbox) + part[add]);
    return {
      minX: Math.min(...at((b) => b.minX, "dx")),
      minY: Math.min(...at((b) => b.minY, "dy")),
      maxX: Math.max(...at((b) => b.maxX, "dx")),
      maxY: Math.max(...at((b) => b.maxY, "dy")),
    };
  }
}

/** The box round `box` and every outline of `joined`; `box` when none is out. */
export function boxAround(box: Box, joined: JoinedGlyphs): Box {
  let all = box;
  for (const { parts, bbox: own } of joined.values()) {
    if (parts.length === 0) continue;
    if (
      own.minX < all.minX ||
      own.minY < all.minY ||
      own.maxX > all.maxX ||
      own.maxY > all.maxY
    )
      all = {
        minX: Math.min(all.minX, own.minX),
        minY: Math.min(all.minY, own.minY),
        maxX: Math.max(all.maxX, own.maxX),
        maxY: Math.max(all.maxY, own.maxY),
      };
  }
  return all;
}

/* ------------------------------------------------------------------ *
 *  Which glyphs belong to which letter
 * ------------------------------------------------------------------ */

/**
 * A line in words and single spaces. A mark typed after a space sits on that
 * space, so the two are not parted.
 */
export const WORDS = /(?:\s[\p{M}\u200c\u200d]|\S)+|\s/gu;
const PIECE = /[^\p{M}\u200c\u200d][\p{M}\u200c\u200d]*|[\p{M}\u200c\u200d]+/gu;
const OPEN_CONJUNCT = /[\u094d\u09cd]\u200d?$/u;
const LETTER = /^\p{L}/u;
/**
 * How a joined letter is spelled out: its marks and joiners in one glyph, what
 * is between them in the next. The first draws the letter, the others nothing.
 *
 * One glyph for all of it would be simpler, but pdf.js takes a glyph whose
 * text holds a nonspacing mark to have no width. It lost count of the pen and
 * put a space inside the next word. So a mark's glyph gets no width to lose,
 * but for one unit: Xpdf's `pdftotext` sorts by place, and read two glyphs
 * that start at one point the wrong way round. The other glyphs share the
 * letter's width, because Xpdf also drops a character that is repeated within
 * a tenth of an em, as the hasant in "ন্দ্র" is.
 */
const SPELLED = /[\p{Mn}\u200c\u200d]+|[^\p{Mn}\u200c\u200d]+/gu;
const HOLDS_MARK = /[\p{Mn}\u200c\u200d]/u;
const MARKS = /^[\p{Mn}\u200c\u200d]/u;
const MARK_ROOM = 1;

/** `letter` as {@link SPELLED}, each piece with its share of `width`. */
function spell(letter: string, width: number): [string, number][] {
  const pieces = letter.match(SPELLED) ?? [];
  const wide = pieces.filter((piece) => !MARKS.test(piece));
  const marks = pieces.length - wide.length;
  const share = Math.floor((width - marks * MARK_ROOM) / wide.length);
  // No room to tell the pieces apart (or a joiner alone, or a lone mark).
  if (pieces.length < 2 || !(share > MARK_ROOM)) return [[letter, width]];
  const own = pieces.map((piece): [string, number] => [
    piece,
    MARKS.test(piece) ? MARK_ROOM : share,
  ]);
  own[0]![1] += width - marks * MARK_ROOM - share * wide.length;
  return own;
}

/**
 * `word` in letters: each with its marks and joiners, and a whole conjunct
 * together. Written out rather than asked of `Intl.Segmenter`, which older
 * browsers lack: this runs for every line in a downloaded font.
 */
function lettersOf(word: string): string[] {
  const out: string[] = [];
  for (const [piece] of word.matchAll(PIECE)) {
    const last = out[out.length - 1];
    if (last && OPEN_CONJUNCT.test(last) && LETTER.test(piece))
      out[out.length - 1] = last + piece;
    else out.push(piece);
  }
  return out;
}

const startsAt = (all: readonly number[], at: number, own: readonly number[]) =>
  own.every((id, i) => all[at + i] === id);

/**
 * Makes joined glyphs, in place, of the letters of `run` that need it; `run`
 * is what the shaper made of `text`. `joining` is for a script whose letters are
 * reordered and merged: there a letter is also joined when its glyphs do not
 * read back as typed. In any other script a letter is left exactly as it was
 * unless the shaper MOVED one of its glyphs.
 *
 * `idsOf` is the ids of what the shaper makes of a piece. It is asked for every
 * letter, and again with the letter before it, so the caller keeps the answers.
 */
export function joinLetters(
  run: FontkitRun,
  text: string,
  idsOf: (piece: string) => readonly number[],
  joined: JoinedGlyphs,
  joining: boolean,
): void {
  const glyphFor = (text: string, parts: readonly Part[], width: number) => {
    const places = parts.map((p) => `${p.glyph.id},${p.dx},${p.dy}`);
    const key = `${text}|${width}|${places.join(";")}`;
    let glyph = joined.get(key);
    if (!glyph) {
      glyph = new JoinedGlyph(FIRST_ID + joined.size, text, parts, width);
      joined.set(key, glyph);
    }
    return glyph;
  };

  /** One letter's glyphs, drawn where the shaper put them. */
  const joinedLetter = (
    letter: string,
    glyphs: readonly RawGlyph[],
    at: readonly Position[],
  ): JoinedGlyph[] => {
    let pen = 0;
    const parts: Part[] = [];
    glyphs.forEach((glyph, i) => {
      const { xOffset, yOffset, xAdvance } = at[i]!;
      if (glyph.path.commands.length > 0)
        parts.push({
          glyph,
          dx: Math.round(pen + xOffset),
          dy: Math.round(yOffset),
        });
      pen += xAdvance;
    });
    return spell(letter, Math.max(0, Math.round(pen))).map(([text, width], i) =>
      glyphFor(text, i === 0 ? parts : [], width),
    );
  };

  const glyphs = run.glyphs.splice(0) as RawGlyph[];
  const places = (run.positions as Position[]).splice(0);
  const all = glyphs.map((glyph) => glyph.id);

  const emit = (letter: string, from: number, to: number) => {
    const own = glyphs.slice(from, to);
    const at = places.slice(from, to);
    const moved = at.some(
      (p, i) =>
        p.xOffset !== 0 ||
        p.yOffset !== 0 ||
        (p.xAdvance === 0 && own[i]!.advanceWidth !== 0),
    );
    // Reads back as typed: the right characters, and none of them a mark,
    // which needs a glyph spelled out for it (see {@link SPELLED}).
    const reads = () =>
      !HOLDS_MARK.test(letter) &&
      String.fromCodePoint(...own.flatMap((g) => g.codePoints)) === letter;
    const plain =
      !moved &&
      (!joining ||
        (at.every((p, i) => p.xAdvance === own[i]!.advanceWidth) && reads()));
    // A blank glyph stays in sight: `.notdef` is refused by its id.
    if (own.length === 0 || plain || all.slice(from, to).includes(0)) {
      run.glyphs.push(...own);
      run.positions.push(...at);
      return;
    }
    for (const glyph of joinedLetter(letter, own, at)) {
      run.glyphs.push(glyph);
      run.positions.push({
        xAdvance: glyph.advanceWidth,
        yAdvance: 0,
        xOffset: 0,
        yOffset: 0,
      });
    }
  };

  let at = 0;
  let done = 0;
  for (const [word] of text.matchAll(WORDS)) {
    const own = word === text ? all : idsOf(word);
    // Never seen; then nothing here knows where its letters end.
    if (!startsAt(all, at, own)) break;
    const end = at + own.length;
    // A letter is shaped after the one before it, because its form may
    // depend on that one, and its glyphs are the ones it adds.
    const letters: [string, number][] = [];
    let from = at;
    let before = "";
    for (const letter of lettersOf(word)) {
      const lead = idsOf(before).length;
      const added = idsOf(before + letter).slice(lead);
      if (!startsAt(all, from, added)) break;
      letters.push([letter, added.length]);
      from += added.length;
      before = letter;
    }
    if (letters.map(([l]) => l).join("") === word && from === end)
      for (const [letter, count] of letters) emit(letter, at, (at += count));
    else emit(word, at, end);
    at = end;
    done += word.length;
  }
  if (at < glyphs.length) emit(text.slice(done), at, glyphs.length);
}

/* ------------------------------------------------------------------ *
 *  The embedded font
 * ------------------------------------------------------------------ */

/** fontkit's TrueType subset, as far as it is used here. */
interface TrueTypeSubset {
  readonly font: {
    maxp: Record<string, number>;
    hhea: Record<string, number>;
    head: Record<string, number>;
  };
  includeGlyph(glyph: FontkitGlyph | number): number;
  _addGlyph(id: number): number;
  glyf: Uint8Array[];
  offset: number;
  loca: { offsets: number[]; version: number };
  hmtx: { metrics: { advance: number; bearing: number }[] };
}

/* Composite flags: word arguments, that are x and y; more follow; overlap. */
const PLACED = 0x0001 | 0x0002;
const MORE = 0x0020;
const OVERLAP = 0x0400;

/** Can this font hold a composite glyph? Every shipped face can. */
export function hasTrueTypeOutlines(font: FontkitFont): boolean {
  const { directory } = font as unknown as {
    directory?: { tables: Record<string, unknown> };
  };
  return directory?.tables.glyf !== undefined;
}

/** Teach a fontkit subset to write the joined glyphs `layout()` answers with. */
export function writeJoinedGlyphs<T>(plain: T): T {
  const subset = plain as unknown as TrueTypeSubset;
  const include = subset.includeGlyph.bind(subset);
  const add = subset._addGlyph.bind(subset);
  const joined = new Map<number, JoinedGlyph>();
  subset.includeGlyph = (glyph) => {
    if (glyph instanceof JoinedGlyph) joined.set(glyph.id, glyph);
    return include(glyph);
  };
  subset._addGlyph = (id) => {
    const glyph = joined.get(id);
    if (!glyph) return add(id);
    const { parts, advanceWidth: advance } = glyph;
    const box = glyph.bbox;
    // Ten bytes of head and eight a part, on a four byte boundary.
    const data = new Uint8Array(
      parts.length === 0 ? 0 : Math.ceil((10 + parts.length * 8) / 4) * 4,
    );
    if (parts.length > 0) {
      const view = new DataView(data.buffer);
      [-1, box.minX, box.minY, box.maxX, box.maxY].forEach((value, i) =>
        view.setInt16(i * 2, value),
      );
      parts.forEach((part, i) => {
        const more = i < parts.length - 1 ? MORE : 0;
        const at = 10 + i * 8;
        view.setUint16(at, PLACED | more | (i === 0 ? OVERLAP : 0));
        view.setUint16(at + 2, include(part.glyph.id));
        view.setInt16(at + 4, part.dx);
        view.setInt16(at + 6, part.dy);
      });
    }
    subset.glyf.push(data);
    subset.loca.offsets.push(subset.offset);
    subset.offset += data.length;
    // The left bearing has to BE the left edge, or a reader shifts the glyph.
    subset.hmtx.metrics.push({
      advance,
      bearing: parts.length === 0 ? 0 : box.minX,
    });

    // The short form of `loca` ends at 128 KB, which these glyphs can pass.
    subset.loca.version = 1;
    const { maxp, hhea, head } = subset.font;
    const raise = (of: Record<string, number>, name: string, to: number) => {
      of[name] = Math.min(0xffff, Math.max(of[name]!, to));
    };
    raise(hhea, "advanceWidthMax", advance);
    raise(maxp, "maxComponentElements", parts.length);
    // A part can be a composite itself; its limits are the font's old ones.
    const old = (limits.get(maxp) ?? { ...maxp }) as Record<string, number>;
    limits.set(maxp, old);
    raise(maxp, "maxComponentDepth", old.maxComponentDepth! + 1);
    const points = Math.max(old.maxPoints!, old.maxComponentPoints!);
    raise(maxp, "maxComponentPoints", parts.length * points);
    const contours = Math.max(old.maxContours!, old.maxComponentContours!);
    raise(maxp, "maxComponentContours", parts.length * contours);
    if (parts.length > 0) {
      head.xMin = Math.min(head.xMin!, box.minX);
      head.yMin = Math.min(head.yMin!, box.minY);
      head.xMax = Math.max(head.xMax!, box.maxX);
      head.yMax = Math.max(head.yMax!, box.maxY);
    }
    return subset.glyf.length - 1;
  };
  return plain;
}

/** What each font's `maxp` said before a joined glyph raised it. */
const limits = new WeakMap<object, object>();
