/**
 * The pictures of a page, for PDF to HTML and PDF to EPUB: where they are,
 * read from pdf.js's operator list, and what they look like, cut from the
 * page as pdf.js draws it.
 *
 * CUT FROM THE DRAWN PAGE, not taken out of the file as Extract Images does:
 * a picture cropped in the document stays cropped, a box drawn over part of
 * one stays over it, and every codec, mask and colour space comes out as a
 * reader sees it. The price is that the picture is re-encoded at
 * {@link PICTURE_DPI}.
 */
import type { OpsLike as PathOps } from "./form-detect-paths";
import { AXIS_EPS, concat } from "./page-matrix";
import { rethrowPartMissing } from "./part-missing";
import {
  PICTURE_DPI,
  PICTURE_MIN_POINTS,
  PICTURES_MAX_MB,
} from "./reflow-options";

/** A picture over this share of a page of text is its background or a scan. */
const BACKGROUND_SHARE = 0.7;
/** Characters that make a page one of text, not a picture with a caption. */
const TEXT_PAGE_CHARS = 200;
/** Boxes this close, in points, are one picture stored in pieces. */
const JOIN_POINTS = 1.5;
/** Pieces looked at on one page; a page of more has a pattern, not pictures. */
const MAX_PIECES = 2_000;
const MAX_DEVICE_PX = 4_000;
const JPEG_QUALITY = 0.86;

/** left, bottom, right, top. */
export type Box = [number, number, number, number];
type Matrix = readonly number[];

/** The operator codes the walker reads; pdf.js's `OPS` satisfies it. */
export type PictureOps = Pick<
  PathOps,
  | "save"
  | "restore"
  | "transform"
  | "paintFormXObjectBegin"
  | "paintFormXObjectEnd"
  | "constructPath"
> &
  Record<
    | "clip"
    | "eoClip"
    | "beginGroup"
    | "endGroup"
    | "setTextRenderingMode"
    | "paintImageXObject"
    | "paintInlineImageXObject"
    | "paintImageMaskXObject"
    | "paintImageXObjectRepeat"
    | "paintImageMaskXObjectRepeat"
    | "paintInlineImageXObjectGroup"
    | "paintImageMaskXObjectGroup",
    number
  >;

interface Piece {
  box: Box;
  /** pdf.js's name for the image, the same on every page once it is shared. */
  id: string | null;
}

const numbers = (value: unknown, count: number): number[] | null => {
  if (!value || typeof (value as ArrayLike<number>).length !== "number")
    return null;
  const out = Array.from(value as ArrayLike<number>).slice(0, count);
  return out.length === count && out.every((n) => Number.isFinite(n))
    ? out
    : null;
};

function boxUnder(m: Matrix, [x0, y0, x1, y1]: readonly number[]): Box {
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [x, y] of [
    [x0!, y0!],
    [x1!, y0!],
    [x0!, y1!],
    [x1!, y1!],
  ]) {
    xs.push(m[0]! * x! + m[2]! * y! + m[4]!);
    ys.push(m[1]! * x! + m[3]! * y! + m[5]!);
  }
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

const overlap = (a: Box, b: Box): Box => [
  Math.max(a[0], b[0]),
  Math.max(a[1], b[1]),
  Math.min(a[2], b[2]),
  Math.min(a[3], b[3]),
];

const area = (b: Box) => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);

/** Every image a page paints, as the part of its box the clip leaves. */
export function paintedPictures(
  fnArray: ArrayLike<number>,
  argsArray: ArrayLike<unknown>,
  OPS: PictureOps,
): { pieces: Piece[]; hiddenText: boolean } {
  const pieces: Piece[] = [];
  let hiddenText = false;
  let ctm: Matrix = [1, 0, 0, 1, 0, 0];
  let clip: Box = [-Infinity, -Infinity, Infinity, Infinity];
  const stack: { ctm: Matrix; clip: Box }[] = [];
  let pendingClip = false;
  const push = () => stack.push({ ctm, clip });
  const pop = () => {
    const top = stack.pop();
    if (top) ({ ctm, clip } = top);
  };
  const paint = (m: Matrix | null, id: unknown) => {
    if (pieces.length >= MAX_PIECES) return;
    const box = overlap(boxUnder(m ? concat(ctm, m) : ctm, [0, 0, 1, 1]), clip);
    if (area(box) > AXIS_EPS)
      pieces.push({ box, id: typeof id === "string" ? id : null });
  };
  const each = (list: unknown, id: unknown) => {
    for (const entry of (list as { transform?: unknown }[] | undefined) ?? []) {
      const m = numbers(entry?.transform, 6);
      if (m) paint(m, id);
    }
  };
  const repeat = (
    at: unknown,
    m: (x: number, y: number) => Matrix,
    id: unknown,
  ) => {
    const points = at as ArrayLike<number> | undefined;
    for (let k = 0; k + 1 < (points?.length ?? 0); k += 2)
      paint(m(points![k]!, points![k + 1]!), id);
  };

  for (let i = 0; i < fnArray.length; i++) {
    const args = (argsArray[i] ?? []) as unknown[];
    switch (fnArray[i]) {
      case OPS.save:
        push();
        break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd:
      case OPS.endGroup:
        pop();
        break;
      case OPS.transform: {
        const m = numbers(args, 6);
        if (m) ctm = concat(ctm, m);
        break;
      }
      case OPS.paintFormXObjectBegin: {
        push();
        const m = numbers(args[0], 6);
        if (m) ctm = concat(ctm, m);
        const bbox = numbers(args[1], 4);
        if (bbox) clip = overlap(clip, boxUnder(ctm, bbox));
        break;
      }
      case OPS.beginGroup: {
        // The group's box is under the form's matrix, which the form begin
        // that follows applies (`./form-detect-paths`).
        push();
        const g = args[0] as { matrix?: unknown; bbox?: unknown } | undefined;
        const bbox = numbers(g?.bbox, 4);
        const m = numbers(g?.matrix, 6);
        if (bbox)
          clip = overlap(clip, boxUnder(m ? concat(ctm, m) : ctm, bbox));
        break;
      }
      case OPS.clip:
      case OPS.eoClip:
        pendingClip = true;
        break;
      case OPS.constructPath: {
        const bbox = pendingClip ? numbers(args[2], 4) : null;
        pendingClip = false;
        if (bbox) clip = overlap(clip, boxUnder(ctm, bbox));
        break;
      }
      case OPS.setTextRenderingMode:
        if (args[0] === 3) hiddenText = true;
        break;
      case OPS.paintImageXObject:
        paint(null, args[0]);
        break;
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject:
        paint(null, null);
        break;
      case OPS.paintImageXObjectRepeat:
        repeat(
          args[3],
          (x, y) => [Number(args[1]), 0, 0, Number(args[2]), x, y],
          args[0],
        );
        break;
      case OPS.paintImageMaskXObjectRepeat:
        repeat(
          args[5],
          (x, y) => [
            Number(args[1]),
            Number(args[2]),
            Number(args[3]),
            Number(args[4]),
            x,
            y,
          ],
          null,
        );
        break;
      case OPS.paintInlineImageXObjectGroup:
        each(args[1], null);
        break;
      case OPS.paintImageMaskXObjectGroup:
        each(args[0], null);
        break;
    }
  }
  return { pieces, hiddenText };
}

/**
 * The pictures among a page's painted images: pieces that touch are one, a
 * scan or a background behind text is none, and icons and rules are too
 * small to be one.
 */
export function pagePictures(
  { pieces, hiddenText }: { pieces: readonly Piece[]; hiddenText: boolean },
  page: Box,
  characters: number,
): Piece[] {
  const textPage = hiddenText || characters > TEXT_PAGE_CHARS;
  const background = (box: Box) =>
    textPage && area(box) >= BACKGROUND_SHARE * area(page);
  const groups: Piece[] = [];
  for (const piece of pieces) {
    let box = overlap(piece.box, page);
    if (!(area(box) > 0) || background(box)) continue;
    let { id } = piece;
    // Joined until nothing more touches: a joined box can reach another.
    for (let k = groups.length - 1; k >= 0; k--) {
      const other = groups[k]!;
      const near =
        box[0] - JOIN_POINTS <= other.box[2] &&
        other.box[0] - JOIN_POINTS <= box[2] &&
        box[1] - JOIN_POINTS <= other.box[3] &&
        other.box[1] - JOIN_POINTS <= box[3];
      if (!near) continue;
      box = [
        Math.min(box[0], other.box[0]),
        Math.min(box[1], other.box[1]),
        Math.max(box[2], other.box[2]),
        Math.max(box[3], other.box[3]),
      ];
      id = null;
      groups.splice(k, 1);
      k = groups.length;
    }
    groups.push({ box, id });
  }
  return groups.filter(
    ({ box }) =>
      box[2] - box[0] >= PICTURE_MIN_POINTS &&
      box[3] - box[1] >= PICTURE_MIN_POINTS &&
      !background(box),
  );
}

/** A picture's place: on its page in PDF points, and in the drawn page. */
export interface PicturePlace {
  /** 0-based. */
  pageIndex: number;
  /** PDF points, y up. */
  box: Box;
  /** left, top, right, bottom as shares of the page as displayed. */
  view: Box;
  id: string | null;
}

export interface Picture extends PicturePlace {
  data: Blob;
  type: "image/jpeg" | "image/png";
  /** Pixels. */
  width: number;
  height: number;
  /** The same for two pictures with the same bytes. */
  key: string;
}

/** What the walker needs of a pdf.js page. */
interface PicturePage {
  view: number[];
  getOperatorList(params?: { listOnly: true }): Promise<{
    fnArray: ArrayLike<number>;
    argsArray: ArrayLike<unknown>;
  }>;
  getViewport(o: { scale: number }): {
    width: number;
    height: number;
    convertToViewportPoint(x: number, y: number): number[];
  };
}

/** Where the pictures of one page are. A page that cannot be read has none. */
export async function picturesOfPage(
  page: unknown,
  pageIndex: number,
  characters: number,
  OPS: PictureOps,
): Promise<PicturePlace[]> {
  const p = page as PicturePage;
  try {
    const { fnArray, argsArray } = await p.getOperatorList({ listOnly: true });
    const viewport = p.getViewport({ scale: 1 });
    return pagePictures(
      paintedPictures(fnArray, argsArray, OPS),
      p.view as Box,
      characters,
    ).map(({ box, id }) => {
      const a = viewport.convertToViewportPoint(box[0], box[1]);
      const b = viewport.convertToViewportPoint(box[2], box[3]);
      return {
        pageIndex,
        box,
        id,
        view: [
          Math.min(a[0]!, b[0]!) / viewport.width,
          Math.min(a[1]!, b[1]!) / viewport.height,
          Math.max(a[0]!, b[0]!) / viewport.width,
          Math.max(a[1]!, b[1]!) / viewport.height,
        ],
      };
    });
  } catch (err) {
    rethrowPartMissing(err);
    return [];
  }
}

const spot = (box: Box) => box.map((n) => Math.round(n)).join();

/**
 * The pictures that run through the document as a header line does: the same
 * thing (`sameAs`) in the same place on at least half the pages, in a
 * document of three pages or more. One list for each such picture.
 */
export function runningPictures<P extends PicturePlace>(
  pictures: readonly P[],
  pageCount: number,
  sameAs: (picture: P) => string | null,
): P[][] {
  const groups = new Map<string, P[]>();
  for (const picture of pictures) {
    const same = sameAs(picture);
    if (same === null) continue;
    const key = `${same}|${spot(picture.box)}`;
    groups.set(key, [...(groups.get(key) ?? []), picture]);
  }
  const needed = Math.max(3, Math.ceil(pageCount / 2));
  return [...groups.values()].filter(
    (group) => new Set(group.map((p) => p.pageIndex)).size >= needed,
  );
}

/**
 * Cut the pictures out, without those that run through the document. A logo
 * pdf.js shares between pages carries one name from the third page on, so it
 * is known before anything is drawn and drawn once, to know it by its bytes
 * on the first two pages as well. Any other is known by its bytes alone.
 */
export async function cutWithoutRunning(
  places: readonly PicturePlace[],
  pageCount: number,
  cutThem: (places: readonly PicturePlace[]) => Promise<CutPictures>,
): Promise<CutPictures> {
  const shared = runningPictures(places, pageCount, (p) =>
    p.id?.startsWith("g_") ? p.id : null,
  );
  const again = new Set(shared.flatMap((group) => group.slice(1)));
  const firsts = shared.map((group) => group[0]!);
  const { pictures, leftOut } = await cutThem(
    places.filter((place) => !again.has(place)),
  );
  const name = (p: Picture) => `${p.key}|${spot(p.box)}`;
  const running = new Set(
    [
      ...pictures.filter((p) =>
        firsts.some(
          (f) => f.pageIndex === p.pageIndex && spot(f.box) === spot(p.box),
        ),
      ),
      ...runningPictures(pictures, pageCount, (p) => p.key).flat(),
    ].map(name),
  );
  return { pictures: pictures.filter((p) => !running.has(name(p))), leftOut };
}

/** FNV-1a over the bytes, with their count. */
function keyOfBytes(bytes: Uint8Array): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++)
    hash = Math.imul(hash ^ bytes[i]!, 0x01000193);
  return `${(hash >>> 0).toString(16)}-${bytes.length}`;
}

const encode = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

/** True when every pixel is one colour: nothing a reader would miss. */
function oneColour(data: Uint8ClampedArray): boolean {
  for (let i = 4; i < data.length; i++)
    if (data[i] !== data[i % 4]) return false;
  return true;
}

/** Cut one picture out of the drawn page, as the smaller of PNG and JPEG. */
async function cut(
  page: HTMLCanvasElement,
  place: PicturePlace,
): Promise<Picture | null> {
  const left = Math.max(0, Math.floor(place.view[0] * page.width));
  const top = Math.max(0, Math.floor(place.view[1] * page.height));
  const width =
    Math.min(page.width, Math.ceil(place.view[2] * page.width)) - left;
  const height =
    Math.min(page.height, Math.ceil(place.view[3] * page.height)) - top;
  if (width < 1 || height < 1) return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  try {
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(page, left, top, width, height, 0, 0, width, height);
    if (oneColour(ctx.getImageData(0, 0, width, height).data)) return null;
    const [png, jpeg] = [
      await encode(canvas, "image/png"),
      await encode(canvas, "image/jpeg", JPEG_QUALITY),
    ];
    const data = png && (!jpeg || png.size <= jpeg.size) ? png : jpeg;
    if (!data) return null;
    return {
      ...place,
      data,
      type: data === png ? "image/png" : "image/jpeg",
      width,
      height,
      key: keyOfBytes(new Uint8Array(await data.arrayBuffer())),
    };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

export interface CutPictures {
  pictures: Picture[];
  /** Pictures found and not kept: over the limit, or on a page not drawn. */
  leftOut: number;
}

/** Draw the pages that have pictures, one at a time, and cut them out. */
export async function cutPictures(
  bytes: Uint8Array,
  places: readonly PicturePlace[],
  {
    signal,
    onProgress,
    maxBytes = PICTURES_MAX_MB * 1024 * 1024,
  }: {
    signal?: AbortSignal;
    onProgress?: (done: number, total: number) => void;
    maxBytes?: number;
  } = {},
): Promise<CutPictures> {
  const byPage = new Map<number, PicturePlace[]>();
  for (const place of places)
    byPage.set(place.pageIndex, [
      ...(byPage.get(place.pageIndex) ?? []),
      place,
    ]);
  if (!byPage.size) return { pictures: [], leftOut: 0 };
  const { capturePdfPages } = await import("./render");
  // The run's own stop, beside the reader's: a full file ends it early.
  const stop = new AbortController();
  const onAbort = () => stop.abort();
  if (signal?.aborted) stop.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const pictures: Picture[] = [];
  const kept = new Set<string>();
  let blank = 0;
  let size = 0;
  try {
    await capturePdfPages(bytes, {
      dpi: PICTURE_DPI,
      maxDevicePx: MAX_DEVICE_PX,
      pages: [...byPage.keys()],
      signal: stop.signal,
      onProgress,
      onPageFailed: () => {},
      capture: async (canvas, { index }) => {
        for (const place of byPage.get(index) ?? []) {
          const picture = await cut(canvas, place);
          if (!picture) {
            blank += 1;
            continue;
          }
          if (!kept.has(picture.key) && size + picture.data.size > maxBytes) {
            stop.abort();
            break;
          }
          if (!kept.has(picture.key)) size += picture.data.size;
          kept.add(picture.key);
          pictures.push(picture);
        }
        return true;
      },
    });
  } catch (err) {
    rethrowPartMissing(err);
    // The page budget refused this file's images (`./pdfjs-guard`), or the
    // tab could not hold a page. The text is the document: it is kept, and
    // the result says how many pictures are missing.
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
  return { pictures, leftOut: places.length - blank - pictures.length };
}
