/**
 * The document PDF to HTML and PDF to EPUB write: PDF to Markdown's blocks
 * (`readDocumentBlocks`) with their words as styled runs, links laid over
 * them, pictures placed, pages joined into one flow, and a table of contents.
 *
 * Pure: no pdf.js and no DOM. Every string in here is plain TEXT; only the
 * two writers make markup, each through `./reflow-markup`.
 */
import {
  joinWrappedLines,
  linkPlacer,
  readDocumentBlocks,
  runsOnAcrossPages,
  wrapJoint,
  type Block,
  type BlockSpan,
  type MarkdownLink,
} from "./pdf-to-markdown";
import {
  markedRuns,
  stripMarks,
  type StyledRun,
} from "./pdf-to-markdown-emphasis";
import type { DestinationPlace } from "./pdf-outline";
import { isMostlyFromTheRight } from "./reflow-direction";
import type { Picture } from "./reflow-pictures";
import type { PlaceLink, ReflowInput } from "./reflow-read";
import { safeExternalHref } from "./viewer-links";

/** A stretch of text, and the web address or place it links to. */
export interface TextRun extends StyledRun {
  href?: string;
  /** The id of the place it opens; see {@link ReflowDocument.anchors}. */
  place?: string;
}

/** Text, or the point where a page of the PDF starts. */
export type Inline = TextRun | { page: number };

export const isPageStart = (inline: Inline): inline is { page: number } =>
  "page" in inline;

type Body =
  | { kind: "paragraph"; inline: Inline[] }
  | { kind: "heading"; level: number; inline: Inline[] }
  | { kind: "item"; marker: string; inline: Inline[] }
  /** `rightToLeft`: its first column is the rightmost on the page. */
  | { kind: "table"; rows: TextRun[][][]; rightToLeft?: true }
  | { kind: "picture"; picture: Picture }
  /** A page that starts with no text to put its start in. */
  | { kind: "page"; page: number };

export type ReflowBlock = Body & { id: string };

export interface ContentsEntry {
  title: string;
  /** The id of the place it opens. */
  place: string;
  children: ContentsEntry[];
}

export interface ReflowDocument {
  blocks: ReflowBlock[];
  /** Every place something links to, and the index of the block it is in. */
  anchors: Map<string, number>;
  contents: ContentsEntry[];
  contentsFrom: "bookmarks" | "headings" | null;
  linkCount: number;
  tableCount: number;
  pictureCount: number;
  removedLineCount: number;
  /** Most of it is in letters written from the right. */
  fromTheRight: boolean;
}

export const pageAnchor = (page: number) => `page-${page}`;

const textOf = (inline: readonly Inline[]) =>
  inline.map((run) => (isPageStart(run) ? "" : run.text)).join("");

/** A contents page's dotted leaders: one ellipsis reads the same. */
const LEADERS = /\s*(?:\.\s?){4,}\s*/g;

/** What a list line opens with: digits, or one character that is no letter. */
const MARKER = /^\s*(?:\d{1,4}[.)]|[^\p{L}\p{N}\s])\s+(?=\S)/u;

/** Letters written with no space between words, and their punctuation. */
const CJK =
  "\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}\\u3000-\\u303F\\u30FC\\uFF01-\\uFF65";
const ENDS_CJK = new RegExp(`[${CJK}][\u2019\u201D\u2026\u2014]*$`, "u");
const STARTS_CJK = new RegExp(`^[\u2018\u201C\u2026\u2014]*[${CJK}]`, "u");

/**
 * {@link wrapJoint}, and no space where a Chinese or Japanese line was cut:
 * the text wraps somewhere else now, and the space would be a hole in a word.
 * PDF to Markdown still writes one, as it did.
 */
const jointOf: typeof wrapJoint = (before, after) => {
  const joint = wrapJoint(before, after);
  return noSpaceBetween(before, after) ? { ...joint, space: false } : joint;
};

/** Whether both sides of a break are such letters; the ends alone are read. */
function noSpaceBetween(before: string, after: string): boolean {
  return (
    ENDS_CJK.test(stripMarks(before.slice(-16))) &&
    STARTS_CJK.test(stripMarks(after.slice(0, 16)))
  );
}

/**
 * Gives a page's links the words as their block has them. A list item no
 * longer has the marker a link over the whole line covers, and a link's words
 * have a space between any two pieces, which Chinese and Japanese have not.
 */
function wordsInBlocks(blocks: readonly Block[]) {
  const plain = new Map<Block, string>();
  const plainOf = (block: Block) => {
    let text = plain.get(block);
    if (text === undefined) {
      text = stripMarks(joinWrappedLines(block.lines, jointOf));
      plain.set(block, text);
    }
    return text;
  };
  return <L extends Link>(link: L): L => {
    for (const block of blocks) {
      const { span } = block;
      if (span && (link.bottom > span.top || link.top < span.bottom)) continue;
      const texts = [link.text];
      if (block.kind === "item") texts.push(link.text.replace(MARKER, ""));
      for (const text of texts) {
        if (plainOf(block).includes(text)) return { ...link, text };
        const words = text.split(" ");
        if (!words.some((word, i) => i && noSpaceBetween(words[i - 1]!, word)))
          continue;
        const pattern = words
          .map(
            (word, i) =>
              (i ? (noSpaceBetween(words[i - 1]!, word) ? " ?" : " ") : "") +
              word.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&"),
          )
          .join("");
        const found = new RegExp(pattern, "u").exec(plainOf(block));
        if (found) return { ...link, text: found[0] };
      }
    }
    return link;
  };
}

/** A block with where it was, while pages are being put together. */
type Placed = ReflowBlock & { span?: BlockSpan };

interface Link {
  text: string;
  top: number;
  bottom: number;
  href?: string;
  to?: DestinationPlace;
}

/**
 * A contents page's lines are each a link and sit at one pitch, so they read
 * as one paragraph. Lines that are each a link to a place stay lines.
 */
function linkedLines(block: Block, places: readonly PlaceLink[]): Block[] {
  if (block.kind !== "paragraph" || block.lines.length < 2 || !places.length)
    return [block];
  const linked = block.lines.filter((line) => {
    const plain = stripMarks(line);
    return places.some(
      (place) =>
        plain.includes(place.text) && place.text.length * 3 > plain.length,
    );
  });
  if (linked.length * 5 < block.lines.length * 4) return [block];
  return block.lines.map((line) => ({ ...block, lines: [line] }));
}

/** Below any block that starts under the place, above none at all. */
const ONLY_THE_END = 1e6;

/**
 * How far below a place a block starts; 0 when the place is inside it. A
 * place under a block's last baseline is not: a word processor's bookmark is
 * at the top of the space before its heading, a hair inside the paragraph
 * above, and an e-book's chapter opened with that paragraph.
 */
function distance({ top, bottom, base }: BlockSpan, y: number): number {
  if (top < y) return y - top;
  if (base <= y) return 0;
  return bottom <= y ? ONLY_THE_END : Infinity;
}

/** How much lower a block in the place's own column may start and still win. */
const OWN_COLUMN_REACH = 48;

/** The block a point on its page is at or just above, or null. */
function blockAt(
  blocks: readonly Placed[],
  { x, y }: { x: number | null; y: number },
): Placed | null {
  // A step back up the page starts another column.
  const columns: { block: Placed; gap: number; aside: number }[][] = [];
  let above = -Infinity;
  for (const block of blocks) {
    if (!block.span) continue;
    if (block.span.top > above + 1) columns.push([]);
    above = block.span.top;
    const gap = distance(block.span, y);
    if (gap === Infinity) continue;
    const aside = x === null ? 0 : Math.abs(block.span.left - x);
    columns.at(-1)!.push({ block, gap, aside });
  }
  const nearest =
    (reach: number) =>
    (
      a: (typeof columns)[number][number],
      b: (typeof columns)[number][number],
    ) => {
      if (b.aside < a.aside - 36) return b.gap <= a.gap + reach ? b : a;
      if (a.aside < b.aside - 36) return a.gap <= b.gap + reach ? a : b;
      return b.gap < a.gap - 4 ? b : a;
    };
  const best = columns
    .filter((column) => column.length)
    .map((column) => column.reduce(nearest(4)));
  return best.length ? best.reduce(nearest(OWN_COLUMN_REACH)).block : null;
}

/**
 * Where a picture goes among its page's blocks: before the first block that
 * starts below its top, in the column it is in. A column is a run of blocks
 * that go down the page; the picture's is the nearest one starting left of
 * its middle.
 */
function pictureIndex(
  blocks: readonly Placed[],
  [left, , right, top]: Picture["box"],
) {
  const columns: { left: number; from: number; to: number }[] = [];
  let above = Infinity;
  blocks.forEach(({ span }, i) => {
    const column = columns.at(-1);
    if (!span) {
      if (column) column.to = i + 1;
      return;
    }
    if (!column || span.top > above + 1)
      columns.push({ left: span.left, from: i, to: i + 1 });
    else {
      column.left = Math.min(column.left, span.left);
      column.to = i + 1;
    }
    above = span.top;
  });
  const middle = (left + right) / 2;
  let column = columns[0];
  if (!column) return blocks.length;
  for (const next of columns)
    if (
      next.left <= middle &&
      (column.left > middle || next.left > column.left + 1)
    )
      column = next;
  for (let i = column.from; i < column.to; i++) {
    const { span } = blocks[i]!;
    if (span && span.top <= top + 1) return i;
  }
  return column.to;
}

/** `before` and `after` as one sentence, joined as a wrapped line is. */
function joinInline(before: Inline[], after: Inline[]): Inline[] {
  const { drop, space } = jointOf(textOf(before), textOf(after));
  const out = before.map((run) => ({ ...run }));
  const last = out.filter((run): run is TextRun => !isPageStart(run)).at(-1);
  if (last) {
    if (drop) last.text = last.text.slice(0, -1);
    if (space) last.text += " ";
  }
  return [...out, ...after];
}

export function buildReflow(
  input: ReflowInput,
  { removeRepeatedLines }: { removeRepeatedLines: boolean },
): ReflowDocument {
  const read = readDocumentBlocks(input.text, removeRepeatedLines, true);
  let made = 0;
  let linkCount = 0;
  let tableCount = 0;
  /** Links to a place, waiting for the places to have ids. */
  const waiting: { run: TextRun; to: DestinationPlace }[] = [];
  const pictures = new Map<number, Picture[]>();
  for (const picture of input.pictures)
    pictures.set(picture.pageIndex, [
      ...(pictures.get(picture.pageIndex) ?? []),
      picture,
    ]);

  const pages: Placed[][] = read.pages.map((page, p) => {
    const web = (input.text.pages[p]?.links ?? []).flatMap(
      (link: MarkdownLink): Link[] => {
        const href = safeExternalHref(link.url);
        return href ? [{ ...link, href }] : [];
      },
    );
    const asWritten = wordsInBlocks(page.blocks);
    const inside = (input.placeLinks[p] ?? []).map((link) => asWritten(link));
    const place = linkPlacer<Link>(
      [...web.map((link) => asWritten(link)), ...inside],
      noSpaceBetween,
    );
    const runsOf = (raw: string, span?: BlockSpan, leaders = false) =>
      place(raw, span).flatMap(({ text, link }) => {
        const runs: TextRun[] = markedRuns(text);
        if (link) linkCount += 1;
        for (const run of runs) {
          if (leaders) run.text = run.text.replace(LEADERS, " … ");
          if (link?.href) run.href = link.href;
          if (link?.to) waiting.push({ run, to: link.to });
        }
        return runs;
      });
    const blocks = page.blocks
      .flatMap((block) => linkedLines(block, inside))
      .flatMap((block): Placed[] => {
        const id = `b${++made}`;
        const { span } = block;
        if (block.kind === "table") {
          tableCount += 1;
          const width = Math.max(...block.rows.map((row) => row.length));
          return [
            {
              id,
              kind: "table",
              span,
              ...(block.rightToLeft ? { rightToLeft: true as const } : {}),
              rows: block.rows.map((row) =>
                Array.from({ length: width }, (_, i) =>
                  runsOf((row[i] ?? "").replace(/\s+/g, " ").trim(), span),
                ),
              ),
            },
          ];
        }
        const inline = runsOf(
          joinWrappedLines(block.lines, jointOf),
          span,
          block.lines.length === 1 && inside.length > 0,
        );
        if (!textOf(inline).trim()) return [];
        if (block.kind === "heading")
          return [
            {
              id,
              kind: "heading",
              span,
              inline,
              level: Math.min(6, 1 + read.headingRank(block.size)),
            },
          ];
        return [
          block.kind === "item"
            ? { id, kind: "item", span, inline, marker: block.marker }
            : { id, kind: "paragraph", span, inline },
        ];
      });
    // Top to bottom, so two pictures in one gap keep their order.
    const here = [...(pictures.get(p) ?? [])].sort(
      (a, b) => b.box[3] - a.box[3] || a.box[0] - b.box[0],
    );
    const at = here.map((picture) => pictureIndex(blocks, picture.box));
    const out: Placed[] = [];
    for (let i = 0; i <= blocks.length; i++) {
      here.forEach((picture, k) => {
        if (at[k] === i)
          out.push({
            id: `b${++made}`,
            kind: "picture",
            picture,
            span: {
              top: picture.box[3],
              bottom: picture.box[1],
              base: picture.box[1],
              left: picture.box[0],
            },
          });
      });
      if (blocks[i]) out.push(blocks[i]!);
    }
    return out;
  });

  // One flow: a page's start goes inside its first words, and a sentence that
  // runs over the page break is one sentence. A picture or a table between
  // the halves waits until the sentence is over.
  const blocks: ReflowBlock[] = [];
  const same = new Map<string, string>();
  pages.forEach((page, p) => {
    const number = read.pages[p]!.pageNumber;
    const start: Inline = { page: number };
    const words = page.findIndex((b) => b.kind !== "picture");
    const first = page[words];
    let end = blocks.length - 1;
    while (blocks[end]?.kind === "picture" || blocks[end]?.kind === "page")
      end -= 1;
    const last = blocks[end];
    if (
      first?.kind === "paragraph" &&
      (last?.kind === "paragraph" || last?.kind === "item") &&
      runsOnAcrossPages(textOf(last.inline), textOf(first.inline))
    ) {
      last.inline = joinInline(last.inline, [start, ...first.inline]);
      same.set(first.id, last.id);
      blocks.push(...page.filter((b) => b !== first));
      return;
    }
    const lead = page[0];
    if (lead && "inline" in lead) lead.inline = [start, ...lead.inline];
    else blocks.push({ id: `b${++made}`, kind: "page", page: number });
    blocks.push(...page);
  });

  const indexOf = new Map(blocks.map((block, i) => [block.id, i]));
  blocks.forEach((block, i) => {
    if (block.kind === "page") indexOf.set(pageAnchor(block.page), i);
    else if ("inline" in block)
      for (const run of block.inline)
        if (isPageStart(run)) indexOf.set(pageAnchor(run.page), i);
  });

  /** The id of a place: the block on its page it is at or just above. */
  const locate = (to: DestinationPlace): string => {
    const page = pageAnchor(read.pages[to.pageIndex]?.pageNumber ?? 1);
    if (to.y === null) return page;
    const best = blockAt(pages[to.pageIndex] ?? [], { x: to.x, y: to.y });
    return best ? (same.get(best.id) ?? best.id) : page;
  };

  for (const { run, to } of waiting) run.place = locate(to);

  let contents = nested(
    input.bookmarks.map(({ title, depth, to }) => ({
      title,
      depth,
      place: locate(to),
    })),
  );
  let contentsFrom: ReflowDocument["contentsFrom"] = "bookmarks";
  if (!contents.length) {
    contents = nested(
      blocks.flatMap((block) =>
        block.kind === "heading"
          ? [
              {
                title: textOf(block.inline).trim(),
                depth: block.level,
                place: block.id,
              },
            ]
          : [],
      ),
    );
    contentsFrom = contents.length ? "headings" : null;
  }

  const anchors = new Map<string, number>();
  const anchor = (place: string) => anchors.set(place, indexOf.get(place) ?? 0);
  for (const { run } of waiting) anchor(run.place!);
  const visit = (entries: readonly ContentsEntry[]) => {
    for (const entry of entries) {
      anchor(entry.place);
      visit(entry.children);
    }
  };
  visit(contents);

  return {
    blocks: blocks.map((block) => {
      const { span: _, ...rest } = block as Placed;
      return rest as ReflowBlock;
    }),
    anchors,
    contents,
    contentsFrom,
    linkCount,
    tableCount,
    pictureCount: input.pictures.length,
    removedLineCount: read.removedLineCount,
    fromTheRight: isMostlyFromTheRight(input.text.text),
  };
}

/** A flat list with depths as a tree; a skipped depth is closed up. */
function nested(
  entries: readonly { title: string; depth: number; place: string }[],
): ContentsEntry[] {
  const roots: ContentsEntry[] = [];
  const open: { depth: number; children: ContentsEntry[] }[] = [];
  for (const { title, depth, place } of entries) {
    while (open.length && open.at(-1)!.depth >= depth) open.pop();
    const entry: ContentsEntry = { title, place, children: [] };
    (open.at(-1)?.children ?? roots).push(entry);
    open.push({ depth, children: entry.children });
  }
  return roots;
}
