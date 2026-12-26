import type { PDFDocument, PDFFont } from "pdf-lib";
import { PdfEngineError } from "../engine-errors";
import type { StandardFace } from "../font-packs";
import { embedDrawingFont } from "../unicode-font";
import type { ExportFrame } from "./geometry";
import type { Rect, RetypedParagraph, TextEditObject } from "./model";
import { isVisibleShow, type GlyphRef } from "./page-content";
import { runsOffPage, setInFace, substituteFace } from "./paragraph-export";
import {
  changedPart,
  cleanText,
  layoutParagraph,
  type ParagraphLayout,
} from "./paragraph-layout";
import {
  findParagraphs,
  lineArea,
  paragraphRect,
  readPage,
  readParagraph,
  textEditFromParagraph,
  type NamedRun,
  type PageReading,
  type Paragraph,
} from "./paragraphs";
import { needsUnicodeFace, standardFontKey } from "./text";
import type { ReadStyledPage, RunStyleReader } from "./run-styles";

/**
 * Edit text's Paragraph choice: the paragraphs of a page, and new words laid
 * out in the lines the export will write. Both come from the export's own
 * functions, so the finished view on screen and the file break at the same
 * words.
 *
 * Laying out is synchronous, because typing is. Only a font can be late: until
 * it is here the lines are a guess and the edit says "asking"; `onFace` is
 * called when it has come, and the same words are laid out again.
 *
 * Loaded by the editor when Paragraph is chosen, and not before.
 */
export interface ParagraphSession {
  /** The paragraphs that can be retyped among the runs of a page. */
  find<R extends NamedRun>(source: number, runs: readonly R[]): Paragraph<R>[];
  /** The paragraph these runs are, or null if they are none. */
  read(source: number, runs: readonly NamedRun[]): Paragraph | null;
  /** `text` as an edit of the paragraph, in lines. */
  lay(
    source: number,
    p: Paragraph,
    text: string,
    to: LayTarget,
  ): TextEditObject;
  /** The box round it on a displayed page, as the file has it. */
  outline(p: Paragraph, frame: ExportFrame): Rect;
  /**
   * The paragraph's words with those runs changed that were edited by
   * themselves (`textOf`), by line or by Find & replace. Null when a run
   * cannot be told apart in its line.
   */
  withLineEdits<R extends NamedRun>(
    p: Paragraph<R>,
    textOf: (run: R) => string | null,
  ): string | null;
  /** Get the standard substitute ready before a letter asks for it. */
  warm(source: number, p: Paragraph): void;
}

export interface LayTarget {
  id: string;
  /** The page as displayed, and its frame. */
  page: number;
  frame: ExportFrame;
  /** The other edits of the page's own text. What they take away is gone. */
  others: readonly TextEditObject[];
}

/** What came of asking for a face: the face, or why there is none. */
type Face = PDFFont | { refused: string } | "asking";

/**
 * Letters whose middle is this far under a new line's baseline still touch it,
 * in ems: its descenders, and the height of theirs.
 */
const TOUCHES_BELOW_EM = 0.69;
/** An average letter, for the guess drawn while a font is on its way. */
const LETTER_EM = 0.52;

export function openParagraphs(
  styles: RunStyleReader,
  onFace: () => void,
): ParagraphSession {
  const pages = new Map<
    number,
    (ReadStyledPage & { reading: PageReading }) | null
  >();
  const found = new WeakMap<readonly NamedRun[], Paragraph<NamedRun>[]>();
  const known = new Map<string, Paragraph | null>();
  const faces = new Map<string, Face>();
  let scratch: Promise<PDFDocument> | null = null;

  function pageAt(source: number) {
    let read = pages.get(source);
    if (read === undefined) {
      const styled = styles.page(source);
      read = styled && {
        ...styled,
        reading: readPage(styled.lib, styled.page, styled.analysis),
      };
      pages.set(source, read);
    }
    return read;
  }

  function readAt(source: number, runs: readonly NamedRun[]) {
    const key = `${source}|${runs.map((r) => r.transform.slice(4)).join()}`;
    let p = known.get(key);
    if (p === undefined) {
      const at = pageAt(source);
      const read = at && readParagraph(at.reading, runs);
      p = read && typeof read !== "string" ? read : null;
      known.set(key, p);
    }
    return p;
  }

  /** The face for the changed words. Null: the page's own. */
  function faceOf(source: number, p: Paragraph, rest: string): Face | null {
    const name = substituteFace(p, rest);
    if (!name) return null;
    // Which face writes another alphabet depends on the words.
    const key = needsUnicodeFace(rest) ? `words:${rest}` : name;
    return faces.get(key) ?? askFor(source, key, name, rest);
  }

  function askFor(
    source: number,
    key: string,
    name: StandardFace,
    words: string,
  ): Face {
    faces.set(key, "asking");
    scratch ??= pageAt(source)!.lib.PDFDocument.create();
    void scratch
      .then((doc) => embedDrawingFont(doc, [words], name))
      .then(
        (face) => faces.set(key, face),
        (err: unknown) => {
          // A face that did not download is no refusal: it stays "asking", and
          // the export asks again.
          if (err instanceof PdfEngineError && typeof err.cause === "string")
            faces.set(key, { refused: err.cause });
        },
      )
      .finally(onFace);
    return "asking";
  }

  /** Letters that other edits take away with nothing in their place. */
  function cleared(
    source: number,
    { byRun }: PageReading,
    others: readonly TextEditObject[],
  ): Set<GlyphRef> {
    return new Set(
      others.flatMap(({ paragraph, text, run }) => {
        if (!paragraph) return text.trim() ? [] : byRun(run);
        const lines = readAt(source, paragraph.runs)?.glyphs ?? [];
        return lines.filter((_, i) => !paragraph.lines[i]?.text).flat();
      }),
    );
  }

  /** Do the lines under the old ones stand on other text of the page? */
  function runsOverText(
    { glyphsNear }: PageReading,
    p: Paragraph,
    { written }: ParagraphLayout,
    gone: ReadonlySet<GlyphRef>,
  ): boolean {
    const own = new Set(p.glyphs.flat());
    const last = p.lines[p.lines.length - 1]!.down;
    return written.some((line) => {
      if (!line.text || line.down <= last) return false;
      const under = { width: line.width, down: line.down };
      const box = lineArea(p, under);
      const low = lineArea(p, {
        ...under,
        down: line.down + (TOUCHES_BELOW_EM - 0.22) * p.size,
      });
      const area = {
        x0: Math.min(box.x0, low.x0),
        y0: Math.min(box.y0, low.y0),
        x1: Math.max(box.x1, low.x1),
        y1: Math.max(box.y1, low.y1),
      };
      return glyphsNear(area).some((g) => {
        const { cx, cy, unicode } = g.show.glyphs[g.index]!;
        return (
          !own.has(g) &&
          !gone.has(g) &&
          isVisibleShow(g.show) &&
          unicode.trim() !== "" &&
          cx > area.x0 &&
          cx < area.x1 &&
          cy > area.y0 &&
          cy < area.y1
        );
      });
    });
  }

  return {
    find<R extends NamedRun>(source: number, runs: readonly R[]) {
      let list = found.get(runs);
      if (!list) {
        const at = pageAt(source);
        list = at ? findParagraphs(at.reading, runs).paragraphs : [];
        found.set(runs, list);
      }
      return list as Paragraph<R>[];
    },
    read: readAt,
    lay(source, p, typed, { id, page, frame, others }) {
      const text = cleanText(typed);
      const { rest } = changedPart(p, text);
      const face = faceOf(source, p, rest);
      const make = (
        layout: ParagraphLayout,
        said: RetypedParagraph["face"],
      ) => {
        const at = pageAt(source);
        const warning = !at
          ? null
          : runsOffPage(at.page, p, layout)
            ? "off the page"
            : runsOverText(
                  at.reading,
                  p,
                  layout,
                  cleared(source, at.reading, others),
                )
              ? "over text"
              : null;
        return textEditFromParagraph(
          id,
          page,
          p,
          text,
          layout,
          frame,
          said,
          warning,
        );
      };
      if (face === null || (face !== "asking" && !("refused" in face))) {
        const { layout, font } = setInFace(p, text, face);
        return make(
          layout,
          face === null
            ? { kind: "own", label: p.style.fontName }
            : { kind: "substituted", label: font },
        );
      }
      const guess = layoutParagraph(p, text, (line) =>
        [...line].reduce(
          (sum, ch) => sum + (p.advances.get(ch) ?? LETTER_EM * p.size),
          0,
        ),
      );
      return make(
        guess,
        face === "asking"
          ? { kind: "asking", label: "" }
          : { kind: "refused", label: face.refused },
      );
    },
    outline: (p, frame) => paragraphRect(p, p.lines, frame),
    withLineEdits,
    warm(source, p) {
      const { font, bold, italic } = p.style;
      const name = standardFontKey(font, bold, italic);
      if (!faces.has(name)) askFor(source, name, name, "a");
    },
  };
}

const letters = (s: string) => s.normalize("NFKC").replace(/\s+/g, "").length;

function withLineEdits<R extends NamedRun>(
  p: Paragraph<R>,
  textOf: (run: R) => string | null,
): string | null {
  let out = "";
  for (const [i, line] of p.lines.entries()) {
    let text = "";
    let at = 0;
    let changed = false;
    for (const run of p.runs[i]!) {
      while (line.text[at] === " ") text += line.text[at++];
      const from = at;
      for (let left = letters(run.str); left > 0; at++) {
        if (at >= line.text.length) return null;
        left -= letters(line.text[at]!);
      }
      const now = textOf(run);
      changed ||= now !== null;
      text += now === null ? line.text.slice(from, at) : now.trim();
    }
    if (at !== line.text.length) return null;
    // A hyphen that joined two lines may be gone.
    const joint =
      changed && !/[-\u2010\u2013\u2014]$/u.test(text) ? " " : line.joint;
    out += text.trim() ? text + (i < p.lines.length - 1 ? joint : "") : "";
  }
  return cleanText(out);
}
