import {
  PDFArray,
  PDFDict,
  PDFDropdown,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFOperator,
  PDFOperatorNames,
  PDFOptionList,
  PDFStream,
  PDFString,
  PDFTextField,
  adjustDimsForRotation,
  cleanText,
  defaultDropdownAppearanceProvider,
  defaultOptionListAppearanceProvider,
  defaultTextFieldAppearanceProvider,
  lineSplit,
  mergeLines,
  reduceRotation,
  type PDFDocument,
  type PDFField,
  type PDFFont,
} from "pdf-lib";
import {
  MULTILINE_AUTO_SIZE,
  defaultAppearanceFor,
  statedSize,
} from "./auto-text";
import { loadCoverage, packCovers } from "./font-coverage";
import { FONT_PACKS, isSignalCodePoint, type FontPack } from "./font-packs";
import { embedDrawingFont } from "./unicode-font";

/**
 * Draws a form answer that the form's own Helvetica cannot (audit
 * fill-forms#6): the text of one field, in as many downloaded faces as it
 * needs.
 *
 * pdf-lib's own appearance code takes ONE font per field and breaks a line
 * only at a space. So Bengali beside Chinese was refused, and a Chinese
 * paragraph ran off the edge of its box. It also draws each glyph at the
 * font's own width, so kerning is drawn here, between the strings of a `TJ`.
 * Joined letters need nothing here: `cluster-glyphs.ts` makes one glyph of
 * each, for this module and for every tool that draws text.
 *
 * pdf-lib still draws the box: border, background, rotation, colours and
 * clipping are its default providers', called with stand-ins. Each line (or
 * comb cell, or list option) is handed to it as ONE private-use character, so
 * it places the line and never sees the letters; afterwards the operator that
 * would show that character is replaced by the line's glyphs.
 *
 * The field's `/V` is not touched here. It keeps the text as typed.
 *
 * NOT here: right-to-left scripts. No shipped face holds an Arabic or a
 * Hebrew letter, so such a value is refused before it reaches this module.
 */

/** One face a field's text is set in, and what it can draw. */
interface FieldFace {
  readonly font: PDFFont;
  covers(cluster: string): boolean;
  signals(cluster: string): boolean;
}

/** The faces of one field, never empty. The first names its `/DA`. */
export type FieldFaces = readonly FieldFace[];

/** What fontkit's `layout` returns, as far as it is read here. */
interface Shaper {
  readonly unitsPerEm: number;
  layout(text: string): {
    glyphs: {
      id: number;
      advanceWidth: number;
      bbox: { minY: number; maxY: number };
    }[];
    positions: { xAdvance: number; xOffset: number; yOffset: number }[];
  };
}

/** The shaper pdf-lib itself encodes with: the same font object. */
function shaperOf(font: PDFFont): Shaper {
  return (font as unknown as { embedder: { font: Shaper } }).embedder.font;
}

/**
 * Ask fontkit for the shapes that need every mark at its offset
 * (patches/fontkit@2.0.4.patch), in every script. A Bengali or Hindi letter
 * gets them without asking (`fontkit-by-script.ts`).
 */
function placingGlyphs(font: PDFFont): PDFFont {
  Object.assign(shaperOf(font), { placesGlyphs: true });
  return font;
}

/* ------------------------------------------------------------------ *
 *  Letters that belong together, their script, and their face
 * ------------------------------------------------------------------ */

const graphemes = new Intl.Segmenter("und", { granularity: "grapheme" });
/** A joined letter still open: a virama, which binds the next consonant. */
const OPEN_CONJUNCT = /[\u094d\u09cd]\u200d?$/u;
const LETTER = /^\p{L}/u;

/**
 * `text` in the pieces no line break, comb cell or font change may cut: a
 * letter with its marks, and a whole Bengali or Devanagari conjunct (older
 * browsers end a grapheme at the virama inside one).
 */
export function letterClusters(
  text: string,
  pieces = Array.from(graphemes.segment(text), (g) => g.segment),
): string[] {
  const out: string[] = [];
  for (const segment of pieces) {
    const last = out[out.length - 1];
    if (last && OPEN_CONJUNCT.test(last) && LETTER.test(segment))
      out[out.length - 1] = last + segment;
    else out.push(segment);
  }
  return out;
}

/** Scripts that must not be shaped in one run. Kana and Han may. */
const SCRIPTS: readonly (readonly [string, RegExp])[] = [
  ["Latin", /\p{Script=Latin}/u],
  ["Greek", /\p{Script=Greek}/u],
  ["Cyrillic", /\p{Script=Cyrillic}/u],
  ["Bengali", /\p{Script=Bengali}/u],
  ["Devanagari", /\p{Script=Devanagari}/u],
  ["Han", /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u],
  ["Hangul", /\p{Script=Hangul}/u],
];

/** A cluster's script, or null for spaces, digits and punctuation. */
function scriptOf(cluster: string): string | null {
  return SCRIPTS.find(([, re]) => re.test(cluster))?.[0] ?? null;
}

const codePointsOf = (text: string) => [...text].map((c) => c.codePointAt(0)!);

const layoutToSpace = (text: string) => text.replace(/[\r\n\t]+/g, " ");
const INVALID = /[\p{Cs}\p{Noncharacter_Code_Point}]/u;

/**
 * The fewest faces that draw every cluster of `text`, smallest first, or null
 * when some cluster has none. Kana means Japanese and Hangul means Korean, so
 * Han beside either stays in that face while it has the letters; the 10 MB
 * Chinese face is taken only when it is needed.
 */
function facesNeeded(
  text: string,
  covers: (pack: FontPack, cluster: string) => boolean,
): FontPack[] | null {
  const packs = FONT_PACKS.filter((pack) => pack.role === "script");
  const signalled = (pack: FontPack, cluster: string) =>
    codePointsOf(cluster).some((cp) => isSignalCodePoint(pack, cp)) &&
    covers(pack, cluster);
  const clusters = [...new Set(letterClusters(text))];
  const lettered = clusters.filter((c) => scriptOf(c) !== null);
  const chosen = new Set<FontPack>();
  for (const cluster of lettered) {
    if (/\p{Script=Han}/u.test(cluster)) continue;
    const pack = packs.find((p) => signalled(p, cluster));
    if (pack) chosen.add(pack);
  }
  for (const cluster of [...lettered, ...clusters]) {
    if ([...chosen].some((p) => covers(p, cluster))) continue;
    const able = packs.filter((p) => covers(p, cluster));
    const pack = able.find((p) => signalled(p, cluster)) ?? able[0];
    if (!pack) return null;
    chosen.add(pack);
  }
  return packs.filter((p) => chosen.has(p)).sort((a, b) => a.bytes - b.bytes);
}

/**
 * The faces that draw all of `rawTexts`: the one face `embedDrawingFont`
 * picks whenever one is enough, so nothing more is downloaded than before,
 * and otherwise the few that share the text between them. Every refusal is
 * `embedDrawingFont`'s own, in its words.
 */
export async function embedFieldFaces(
  doc: PDFDocument,
  rawTexts: readonly string[],
): Promise<FieldFaces> {
  let refusal: unknown;
  try {
    return onlyFace(await embedDrawingFont(doc, rawTexts));
  } catch (error) {
    refusal = error;
  }
  // Only a refusal for the MIX goes on: every character has a face, and no
  // one face has them all. Anything else (a script with no face, a download
  // that failed) stands as it was said.
  const joined = rawTexts.map(layoutToSpace).join(" ");
  if (INVALID.test(joined)) throw refusal;
  const coverage = await loadCoverage().catch(() => {
    throw refusal;
  });
  const covers = (pack: FontPack, cluster: string) =>
    codePointsOf(cluster).every((cp) => packCovers(coverage, pack, cp));
  const packs = facesNeeded(joined, covers);
  if (!packs || packs.length < 2) throw refusal;

  const faces: FieldFace[] = [];
  for (const pack of packs) {
    const signals = (cluster: string) =>
      codePointsOf(cluster).some((cp) => isSignalCodePoint(pack, cp));
    const own = letterClusters(joined).filter((c) => covers(pack, c));
    // Chosen by name, and SHAPED with its own letters before it is embedded:
    // null is "one of them would come out blank".
    const font = await embedDrawingFont(doc, [own.join("")], "sans", pack);
    if (!font) throw refusal;
    faces.push({
      font: placingGlyphs(font),
      covers: (c) => covers(pack, c),
      signals,
    });
  }
  return faces;
}

/** One embedded font as a field's only face. */
const onlyFace = (font: PDFFont): FieldFaces => [
  { font: placingGlyphs(font), covers: () => true, signals: () => false },
];

/** One cluster with the face and script it is set in. */
interface Letter {
  readonly text: string;
  readonly face: number;
  readonly script: string | null;
}

/**
 * Give every cluster its face and script. A space, a digit or a full stop
 * follows the letters before it (or, at the start, after it), so it neither
 * changes the font nor breaks a run in the middle of a sentence.
 */
function lettersOf(text: string, faces: FieldFaces): Letter[] {
  const out: Letter[] = [];
  const clusters = letterClusters(text);
  const firstCovering = (cluster: string) => {
    const at = faces.findIndex((f) => f.covers(cluster));
    return at < 0 ? 0 : at;
  };
  const lead = clusters.find((c) => scriptOf(c) !== null);
  let script = lead ? scriptOf(lead) : null;
  let face = -1;
  const faceFor = (cluster: string) => {
    const at = faces.findIndex((f) => f.signals(cluster) && f.covers(cluster));
    return at < 0 ? firstCovering(cluster) : at;
  };
  if (lead) face = faceFor(lead);
  for (const cluster of clusters) {
    const own = scriptOf(cluster);
    if (own !== null) {
      script = own;
      face = faceFor(cluster);
    } else if (face < 0 || !faces[face]!.covers(cluster)) {
      face = firstCovering(cluster);
    }
    out.push({ text: cluster, face, script });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 *  Shaping and measuring, in units of one em
 * ------------------------------------------------------------------ */

interface PlacedGlyph {
  /** How far the pen moves after it. */
  readonly advance: number;
  /** How far a reader moves by itself: the width the PDF font states. */
  readonly stated: number;
  readonly dx: number;
  readonly dy: number;
  /** Where its ink ends below and above the baseline. */
  readonly bottom: number;
  readonly top: number;
}

interface ShapedRun {
  readonly font: PDFFont;
  readonly text: string;
  readonly glyphs: readonly PlacedGlyph[];
}

function createSetter(faces: FieldFaces) {
  const cache = new Map<string, ShapedRun>();
  const shapeRun = (face: number, text: string): ShapedRun => {
    const key = `${face}:${text}`;
    const hit = cache.get(key);
    if (hit) return hit;
    const font = faces[face]!.font;
    const shaper = shaperOf(font);
    const em = shaper.unitsPerEm;
    const { glyphs, positions } = shaper.layout(text);
    const run: ShapedRun = {
      font,
      text,
      glyphs: glyphs.map((glyph, i) => {
        const dy = positions[i]!.yOffset / em;
        // A glyph with no outline (a space) has an endless box: no ink.
        const { minY, maxY } = glyph.bbox;
        const inked = Number.isFinite(minY) && Number.isFinite(maxY);
        return {
          advance: positions[i]!.xAdvance / em,
          stated: glyph.advanceWidth / em,
          dx: positions[i]!.xOffset / em,
          dy,
          bottom: inked ? dy + minY / em : 0,
          top: inked ? dy + maxY / em : 0,
        };
      }),
    };
    cache.set(key, run);
    return run;
  };
  /** Neighbours that share a face and a script are shaped as one string. */
  const shape = (letters: readonly Letter[]): ShapedRun[] => {
    const runs: ShapedRun[] = [];
    for (let i = 0; i < letters.length;) {
      const { face, script } = letters[i]!;
      let text = "";
      while (letters[i]?.face === face && letters[i]?.script === script)
        text += letters[i++]!.text;
      runs.push(shapeRun(face, text));
    }
    return runs;
  };
  const width = (letters: readonly Letter[]): number =>
    shape(letters).reduce(
      (sum, run) => run.glyphs.reduce((s, g) => s + g.advance, sum),
      0,
    );
  /** The lowest and highest ink of `lines`, from a shared baseline. */
  const ink = (lines: readonly (readonly Letter[])[]) => {
    const glyphs = lines.flatMap((line) =>
      shape(line).flatMap((run) => run.glyphs),
    );
    return {
      bottom: glyphs.reduce((low, g) => Math.min(low, g.bottom), 0),
      top: glyphs.reduce((high, g) => Math.max(high, g.top), 0),
    };
  };
  return { shape, width, ink };
}
type Setter = ReturnType<typeof createSetter>;

/* ------------------------------------------------------------------ *
 *  Line breaking
 * ------------------------------------------------------------------ */

const SPACE = /^\s+$/u;
/** Letters and signs a line may break beside without a space. */
const IDEOGRAPHIC =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\u3000-\u303f\uff00-\uffef]/u;
/** What must not start a line, and what must not end one. */
const NOT_FIRST =
  /^[、。，．！？：；・）」』】〕〉》〙〗”’ーぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ々ゝゞヽヾ…%)\]},.!?:;।॥]/u;
const NOT_LAST = /[（「『【〔〈《〘〖“‘([{]$/u;

interface Word {
  readonly letters: readonly Letter[];
  readonly width: number;
  /** The space after it, dropped when the line ends there. */
  readonly gap: readonly Letter[];
  readonly gapWidth: number;
}

function wordsOf(letters: readonly Letter[], setter: Setter): Word[] {
  const words: Word[] = [];
  for (let i = 0; i < letters.length;) {
    const word: Letter[] = [];
    const gap: Letter[] = [];
    while (i < letters.length && !SPACE.test(letters[i]!.text)) {
      const previous = word[word.length - 1]?.text;
      const next = letters[i]!.text;
      if (
        previous !== undefined &&
        (IDEOGRAPHIC.test(previous) || IDEOGRAPHIC.test(next)) &&
        !NOT_FIRST.test(next) &&
        !NOT_LAST.test(previous)
      )
        break;
      word.push(letters[i++]!);
    }
    while (i < letters.length && SPACE.test(letters[i]!.text))
      gap.push(letters[i++]!);
    words.push({
      letters: word,
      width: setter.width(word),
      gap,
      gapWidth: setter.width(gap),
    });
  }
  return words;
}

/**
 * `words` in lines no wider than `room`. A word that is wider than a whole
 * line is cut between clusters: the alternative is letters outside the box.
 */
function wrap(
  words: readonly Word[],
  room: number,
  setter: Setter,
): Letter[][] {
  const lines: Letter[][] = [];
  let line: Letter[] = [];
  let used = 0;
  let pending: readonly Letter[] = [];
  let pendingWidth = 0;
  const flush = () => {
    lines.push(line);
    line = [];
    used = 0;
    pending = [];
    pendingWidth = 0;
  };
  for (const word of words) {
    if (line.length > 0 && used + pendingWidth + word.width > room) flush();
    line.push(...pending);
    used += pendingWidth;
    if (used + word.width <= room) {
      line.push(...word.letters);
      used += word.width;
    } else {
      for (const letter of word.letters) {
        const w = setter.width([letter]);
        if (line.length > 0 && used + w > room) flush();
        line.push(letter);
        used += w;
      }
    }
    pending = word.gap;
    pendingWidth = word.gapWidth;
  }
  lines.push(line);
  return lines;
}

/* ------------------------------------------------------------------ *
 *  The size, for a field that sizes its own text
 * ------------------------------------------------------------------ */

/** The sizes pdf-lib chooses between, in whole points. */
const MIN_SIZE = 4;
const MAX_SIZE = 500;
/** pdf-lib's line height: the face's height and a fifth. */
const LEADING = 1.2;

const wholeSize = (size: number) =>
  Math.min(MAX_SIZE, Math.max(MIN_SIZE, Math.floor(size) || MIN_SIZE));

/**
 * The largest whole size at which `fits` holds, no larger than an ordinary
 * line of text (`auto-text.ts`); `fits` only ever turns off.
 */
function largestSize(fits: (size: number) => boolean): number {
  let low = MIN_SIZE;
  let high = MULTILINE_AUTO_SIZE;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(middle)) low = middle;
    else high = middle - 1;
  }
  return low;
}

/* ------------------------------------------------------------------ *
 *  Drawing one widget
 * ------------------------------------------------------------------ */

type TextChoiceField = PDFTextField | PDFDropdown | PDFOptionList;
type Widget = ReturnType<TextChoiceField["acroField"]["getWidgets"]>[number];

/** `target` with some members replaced and every other one its own. */
function standIn<T extends object>(target: T, own: Record<string, unknown>): T {
  return new Proxy(target, {
    get(object, key) {
      if (typeof key === "string" && Object.hasOwn(own, key)) return own[key];
      const value: unknown = Reflect.get(object, key, object);
      return typeof value === "function"
        ? (value as (...a: unknown[]) => unknown).bind(object)
        : value;
    },
  });
}

const number = (value: number) =>
  PDFNumber.of(Math.round(value * 1000) / 1000 || 0);

/** The operators that show one line's glyphs from where `Tm` left the pen. */
function showRuns(
  runs: readonly ShapedRun[],
  size: number,
  array: () => PDFArray,
): PDFOperator[] {
  const out: PDFOperator[] = [];
  let rise = 0;
  const setRise = (value: number) => {
    if (value === rise) return;
    out.push(PDFOperator.of(PDFOperatorNames.SetTextRise, [number(value)]));
    rise = value;
  };
  for (const run of runs) {
    // pdf-lib's own encoder: it adds the glyphs to the subset it embeds and
    // answers in that subset's ids, one per glyph of the same layout.
    const codes = run.font.encodeText(run.text).asString().match(/.{4}/g) ?? [];
    if (codes.length !== run.glyphs.length)
      throw new Error("The font drew a different text than it measured");
    out.push(
      PDFOperator.of(PDFOperatorNames.SetFontAndSize, [
        PDFName.of(run.font.name),
        number(size),
      ]),
    );
    let shown = array();
    let hex = "";
    // Where a reader's pen is, less where the shaper wants it.
    let ahead = 0;
    const endHex = () => {
      if (hex) shown.push(PDFHexString.of(hex));
      hex = "";
    };
    const endArray = () => {
      endHex();
      if (shown.size() > 0)
        out.push(PDFOperator.of(PDFOperatorNames.ShowTextAdjusted, [shown]));
      shown = array();
    };
    const moveTo = (want: number) => {
      const by = Math.round((ahead - want) * 1000 * 1000) / 1000;
      if (by === 0) return;
      endHex();
      shown.push(PDFNumber.of(by));
      ahead = want;
    };
    run.glyphs.forEach((glyph, i) => {
      const lift = glyph.dy * size;
      if (lift !== rise) endArray();
      setRise(lift);
      moveTo(glyph.dx);
      hex += codes[i]!;
      ahead += glyph.stated - glyph.advance;
    });
    moveTo(0);
    endArray();
  }
  setRise(0);
  return out;
}

interface OperatorParts {
  readonly name: string;
  readonly args: readonly unknown[];
}

function drawWidget(
  field: TextChoiceField,
  widget: Widget,
  faces: FieldFaces,
  used: Set<PDFFont>,
): PDFOperator[] {
  const setter = createSetter(faces);
  const heights = faces.map(({ font }) => ({
    full: font.heightAtSize(1),
    above: font.heightAtSize(1, { descender: false }),
  }));
  const above = Math.max(...heights.map((h) => h.above));
  const below = Math.max(...heights.map((h) => h.full - h.above));
  const height = above + below;

  const comb = field instanceof PDFTextField && field.isCombed();
  const list = field instanceof PDFOptionList;
  const multiline = field instanceof PDFTextField && field.isMultiline();

  // The room pdf-lib leaves for text, worked out as its providers do.
  const inset = (widget.getBorderStyle()?.getWidth() ?? 0) + (comb ? 0 : 1);
  const turned = reduceRotation(
    widget.getAppearanceCharacteristics()?.getRotation(),
  );
  const outer = adjustDimsForRotation(widget.getRectangle(), turned);
  const room = {
    width: Math.max(0, outer.width - inset * 2),
    height: Math.abs(outer.height - inset * 2),
  };

  // A size handed down by the form counts in a box of several lines, as in
  // `auto-text.ts`; a single line goes on filling its box without one.
  const da =
    widget.getDefaultAppearance() ??
    field.acroField.getDefaultAppearance() ??
    (multiline
      ? defaultAppearanceFor(
          { PDFDict, PDFHexString, PDFName, PDFString },
          field,
          widget,
        )
      : undefined);
  const stated = statedSize(da) || undefined;
  const letters = (text: string) => lettersOf(text, faces);

  let lines: Letter[][];
  let size: number;
  let selected: number[] = [];
  if (list) {
    const options = field.getOptions();
    if (field.isSorted()) options.sort();
    const chosen = field.getSelected();
    selected = options.flatMap((o, i) => (chosen.includes(o) ? [i] : []));
    lines = options.map((o) => letters(mergeLines(cleanText(o))));
    const widest = Math.max(0, ...lines.map((l) => setter.width(l)));
    size =
      stated ??
      wholeSize(
        Math.min(
          room.width / widest,
          room.height / (LEADING * height * lines.length),
        ),
      );
  } else if (multiline) {
    const paragraphs = lineSplit(cleanText(field.getText() ?? "")).map((p) =>
      wordsOf(letters(p), setter),
    );
    const at = (s: number) =>
      paragraphs.flatMap((p) => wrap(p, room.width / s, setter));
    size =
      stated ??
      largestSize((s) => at(s).length * LEADING * height * s <= room.height);
    lines = at(size);
  } else {
    const text =
      field instanceof PDFTextField
        ? (field.getText() ?? "")
        : (field.getSelected()[0] ?? "");
    const line = letters(mergeLines(cleanText(text)));
    lines = comb ? line.map((letter) => [letter]) : [line];
    const widest = Math.max(0, ...lines.map((l) => setter.width(l)));
    if (comb) {
      const cell = room.width / (field.getMaxLength() ?? 1);
      size =
        stated ??
        wholeSize(Math.min((cell * 0.75) / widest, room.height / height));
    } else {
      size =
        stated ??
        wholeSize(
          Math.min(room.width / widest, room.height / (LEADING * height)),
        );
    }
  }

  if (!list && !multiline) {
    // A size that suits Helvetica (many forms state the one that filled the
    // box) can be too large for stacked letters, and the box cuts what is
    // outside it. Smaller letters are better than cut ones.
    const { top, bottom } = setter.ink(lines);
    if (size * (top - bottom) > room.height)
      size = wholeSize(room.height / (top - bottom));
  }

  // One private-use character per line. Comb cells are counted in UTF-16
  // units by pdf-lib, so theirs come from the plane where one is one unit.
  const base = comb ? 0xe000 : 0xf0000;
  const marks = lines.map((_, i) => String.fromCodePoint(base + i));
  const lineOf = (mark: string): Letter[] =>
    mark === "" ? [] : (lines[mark.codePointAt(0)! - base] ?? []);

  const drawn = new Map<unknown, Letter[]>();
  const pen = {
    name: faces[0]!.font.name,
    encodeText(mark: string) {
      const placeholder = PDFHexString.of("");
      drawn.set(placeholder, lineOf(mark));
      return placeholder;
    },
    widthOfTextAtSize: (mark: string, s: number) =>
      setter.width(lineOf(mark)) * s,
    heightAtSize: (s: number, options?: { descender?: boolean }) =>
      (options?.descender === false ? above : height) * s,
  } as unknown as PDFFont;

  // The size is settled above and handed over as a stated one. The field's
  // own /DA is only read: a field that sizes its own text goes on doing so.
  const keepDa = { setDefaultAppearance: () => undefined };
  const box = standIn(widget, {
    ...keepDa,
    getDefaultAppearance: () => `${da ?? ""} /${pen.name} ${size} Tf`,
  });
  const acroField = standIn(field.acroField, keepDa);
  let operators: PDFOperator[];
  if (list) {
    operators = defaultOptionListAppearanceProvider(
      standIn(field, {
        acroField,
        getOptions: () => [...marks],
        getSelected: () => selected.map((i) => marks[i]!),
        isSorted: () => false,
      }),
      box,
      pen,
    ) as PDFOperator[];
  } else if (field instanceof PDFTextField) {
    operators = defaultTextFieldAppearanceProvider(
      standIn(field, {
        acroField,
        getText: () => marks.join(comb ? "" : "\n"),
      }),
      box,
      pen,
    ) as PDFOperator[];
  } else {
    operators = defaultDropdownAppearanceProvider(
      standIn(field, { acroField, getSelected: () => [marks[0]!] }),
      box,
      pen,
    ) as PDFOperator[];
  }

  // pdf-lib's baselines leave no room below the letters: a multi-line answer
  // that fills its box had its last line's tails clipped, and a single line
  // sat low by half of them.
  const lift = (list || multiline ? below : below / 2) * size;
  const ink = setter.ink(list || multiline ? [] : lines);
  /** One line's baseline, moved only when its ink would leave the box. */
  const settle = (y: number) => {
    if (list || multiline) return y;
    const lowest = inset - ink.bottom * size;
    const highest = inset + room.height - ink.top * size;
    // Letters taller than the box lose as little as they can on each side.
    if (lowest > highest) return (lowest + highest) / 2;
    return Math.min(highest, Math.max(lowest, y));
  };
  const { context } = field.acroField.dict;
  return operators.flatMap((operator) => {
    const { name, args } = operator as unknown as OperatorParts;
    if (name === PDFOperatorNames.SetTextMatrix) {
      const [a, b, c, d, x, y] = args as PDFNumber[];
      return [
        PDFOperator.of(PDFOperatorNames.SetTextMatrix, [
          a!,
          b!,
          c!,
          d!,
          x!,
          number(settle(y!.asNumber() + lift)),
        ]),
      ];
    }
    const line = name === PDFOperatorNames.ShowText && drawn.get(args[0]);
    if (!line) return [operator];
    const runs = setter.shape(line);
    for (const run of runs) used.add(run.font);
    return showRuns(runs, size, () => PDFArray.withContext(context));
  });
}

/** List `fonts` in a resource dictionary that already has a `/Font` entry. */
function addFonts(resources: PDFDict, fonts: Iterable<PDFFont>): void {
  const listed = resources.lookup(PDFName.of("Font"), PDFDict);
  for (const font of fonts) listed.set(PDFName.of(font.name), font.ref);
}

/**
 * Draw the appearance of a text, dropdown or list-box field from its current
 * value in `faces`. The field's `/V` and `/DA` are read and left alone.
 */
export function drawFieldText(field: TextChoiceField, faces: FieldFaces): void {
  const used = new Set<PDFFont>();
  const provider = (_: unknown, widget: Widget) =>
    drawWidget(field, widget, faces, used);
  // Each overload takes its own field class; the provider reads none of it.
  (
    field as unknown as {
      updateAppearances(font: PDFFont, provider: unknown): void;
    }
  ).updateAppearances(faces[0]!.font, provider);
  for (const widget of field.acroField.getWidgets()) {
    const normal = widget.getAppearances()?.normal;
    if (normal instanceof PDFStream)
      addFonts(normal.dict.lookup(PDFName.of("Resources"), PDFDict), used);
  }
}

/**
 * Redraw a field that shows text in one downloaded font, for the tools that redraw a form
 * they did not fill (Flatten PDF, and Create Forms when it resizes a field).
 * pdf-lib's own layout goes by the height the font states and cut the lowest
 * marks of a Bengali or Hindi answer. False for any other field, such as a
 * button, which the caller leaves to pdf-lib.
 */
export function redrawFieldIn(field: PDFField, font: PDFFont): boolean {
  if (!(
    field instanceof PDFTextField ||
    field instanceof PDFDropdown ||
    field instanceof PDFOptionList
  ))
    return false;
  drawFieldText(field, onlyFace(font));
  return true;
}
