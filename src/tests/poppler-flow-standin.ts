/**
 * What poppler's `pdftotext -bbox-layout` would hand PDF to Word, for runs
 * where poppler is not installed: CI's unit job, and the Windows host this
 * repository is developed on (its `pdftotext` is Xpdf 4.00, which has no
 * `-bbox-layout`). The worker image has the real one, and
 * `pnpm worker:docx-pictures-proof` runs the real one there.
 *
 * ── WHAT IT IMITATES, AND WHERE IT IS SIMPLER ───────────────────────────────
 *
 * The FRAME is poppler's, not pdf.js's: points from the top left of the MEDIA
 * box with the page's /Rotate applied. That is what `printDocBBox` in
 * poppler's `pdftotext.cc` asks for (`displayPage(…, useMediaBox = true …)`),
 * read from its source, not measured here; pdf.js's frame is the crop box.
 * The two differ only on a page whose crop box is not its media box, and the
 * engine maps one into the other (`../lib/workers/pdf-office-export/docx-layout.ts`).
 * Positions come from pdf.js's text content (user space) through that frame,
 * so a cropped fixture reads here as it would from poppler.
 *
 * The GROUPING is simpler than poppler's: a text item joins the line before
 * it when it shares its baseline and follows it; a line joins the block
 * above it when it is the same size, starts at the same left edge, and sits
 * closer than 1.5 times the letter size under it (until later on 2026-12-26:
 * 1.8 times, so no test saw that every line of a text set wider is a block of
 * its own, and the reader's start-up proof was true here and false in the
 * image), also when a line of another column stands between
 * the two (since 2026-12-26; until then each line of two columns side by side
 * was a block). One flow per page. That is enough for the
 * picture-order tests it serves, which ask where a picture lands among
 * paragraphs, not how poppler cuts a hard page into blocks — `flow.test.ts`
 * holds the paragraph rules to poppler's REAL output (`poppler-samples.ts`).
 *
 * Words turned a quarter on the page are a line and a block of their own, each
 * word's box above or below the one before it, as poppler 22.12 gives them
 * (read from the worker image on 2026-12-26; until then they were given the
 * boxes of upright words, and what they did to a Word file's margins showed
 * only there).
 *
 * Text from the right is given as poppler gives it, as it is drawn from left to
 * right (since 2026-12-27). pdf.js puts such a text in its reading order, and
 * until then the reader under test turned it round a second time.
 *
 * It refuses as the runner does: a PDF pdf.js cannot open for want of a
 * password throws `PdfTextOpenError("needs-password")`, any other refusal
 * `PdfTextOpenError("unreadable")`.
 */
import { PDFDocument } from "pdf-lib";
import { PdfEncryptedError } from "@/lib/pdf/engine";
import { awaitPdfjsDocument } from "@/lib/pdf/pdfjs";
import { PDFJS_DOCUMENT_DEFAULTS } from "@/lib/pdf/wasm-assets";
import { flowInReadingOrder } from "@/lib/workers/pdf-text/reading-flow";
import type { FlowWithTables } from "@/lib/workers/pdf-text/ruled-flow";
import type {
  FlowBlock,
  FlowLine,
  FlowPage,
  PdfFlowLayout,
} from "@/lib/workers/pdf-text/parse";
import { PdfTextOpenError } from "@/lib/workers/pdf-text/errors";
import {
  displayTransform,
  unlockObjectStreams,
} from "@/lib/workers/pdf-office-export/page-inventory";
import {
  loadNodePdfjs,
  nodePdfjsAssetDirs,
} from "@/lib/workers/pdf-office-export/pdfjs-node";

/**
 * Lines of one block are at most this many letter sizes apart, baseline to
 * baseline (`maxLineSpacingDelta` in poppler's TextOutputDev.cc is 1.5; at
 * exactly 1.5 the real one goes either way, with the rounding of the file).
 */
const BLOCK_PITCH = 1.5;

/** An item's text from left to right; a number or a Latin word is so already. */
const asDrawn = (str: string, dir: string | undefined) =>
  dir === "rtl"
    ? [...str]
        .reverse()
        .join("")
        .replace(/[0-9A-Za-z](?:\S*[0-9A-Za-z])?/g, (s) =>
          [...s].reverse().join(""),
        )
    : str;

type Matrix = number[];
const apply = (m: Matrix, x: number, y: number): [number, number] => [
  m[0]! * x + m[2]! * y + m[4]!,
  m[1]! * x + m[3]! * y + m[5]!,
];

/** Each page's media box and /Rotate, read by pdf-lib (null when it cannot). */
async function mediaFrames(
  pdf: Uint8Array,
): Promise<{ transform: Matrix }[] | null> {
  try {
    const doc = await PDFDocument.load(pdf, {
      ignoreEncryption: true,
      updateMetadata: false,
      throwOnInvalidObject: false,
    });
    await unlockObjectStreams(doc);
    return doc.getPages().map((page) => {
      const m = page.getMediaBox();
      return displayTransform(
        [m.x, m.y, m.x + m.width, m.y + m.height],
        page.getRotation().angle,
      );
    });
  } catch {
    return null;
  }
}

/** An item that reads up the page (`up`) or down it, from `x`, `y`. */
function turnedLine(
  str: string,
  x: number,
  y: number,
  up: boolean,
  size: number,
  charWidth: number,
): FlowLine {
  const xMin = x - (up ? 0.8 : 0.2) * size;
  const words: FlowLine["words"] = [];
  let at = 0;
  for (const word of str.split(/(\s+)/)) {
    const from = at * charWidth;
    at += word.length;
    const to = at * charWidth;
    if (!word.trim()) continue;
    words.push({
      text: word,
      xMin,
      xMax: xMin + size,
      yMin: up ? y - to : y + from,
      yMax: up ? y - from : y + to,
    });
  }
  return {
    words,
    xMin,
    xMax: xMin + size,
    yMin: Math.min(...words.map((w) => w.yMin)),
    yMax: Math.max(...words.map((w) => w.yMax)),
  };
}

/** poppler's `-bbox-layout` hierarchy for `pdf`, imitated (see above). */
export async function popplerFlowStandIn(
  pdf: Uint8Array,
): Promise<PdfFlowLayout> {
  const pdfjs = await loadNodePdfjs();
  const task = pdfjs.getDocument({
    data: pdf.slice(),
    ...PDFJS_DOCUMENT_DEFAULTS,
    ...nodePdfjsAssetDirs(),
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    isOffscreenCanvasSupported: false,
    enableXfa: false,
    maxImageSize: 1,
  });
  let doc: Awaited<(typeof task)["promise"]>;
  try {
    doc = await awaitPdfjsDocument(task);
  } catch (error) {
    await task.destroy().catch(() => {});
    throw new PdfTextOpenError(
      error instanceof PdfEncryptedError ? "needs-password" : "unreadable",
    );
  }
  try {
    const frames = await mediaFrames(pdf);
    const pages: FlowPage[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const frame =
        frames?.[n - 1]?.transform ??
        Array.from(page.getViewport({ scale: 1 }).transform);
      const content = await page.getTextContent();
      const lines: (FlowLine & { size: number; baseline: number })[] = [];
      const turned: FlowLine[] = [];
      for (const item of content.items as {
        str?: string;
        dir?: string;
        transform?: number[];
        width?: number;
      }[]) {
        const str = asDrawn(item.str ?? "", item.dir);
        if (!str.trim() || !item.transform) continue;
        const t = item.transform;
        const size = Math.hypot(t[2]!, t[3]!) || 1;
        const [x, baseline] = apply(frame, t[4]!, t[5]!);
        const charWidth = (item.width ?? 0) / Math.max(1, str.length);
        const [x1, y1] = apply(frame, t[4]! + t[0]!, t[5]! + t[1]!);
        if (Math.abs(y1 - baseline) > 10 * Math.abs(x1 - x)) {
          turned.push(
            turnedLine(str, x, baseline, y1 < baseline, size, charWidth),
          );
          continue;
        }
        const prev = lines[lines.length - 1];
        const line =
          prev &&
          Math.abs(prev.baseline - baseline) < 0.3 * size &&
          x >= prev.xMax - 1 &&
          x - prev.xMax < 2 * size
            ? prev
            : (() => {
                const fresh = {
                  words: [] as FlowLine["words"],
                  xMin: Infinity,
                  yMin: baseline - 0.8 * size,
                  xMax: -Infinity,
                  yMax: baseline + 0.2 * size,
                  size,
                  baseline,
                };
                lines.push(fresh);
                return fresh;
              })();
        let at = 0;
        for (const word of str.split(/(\s+)/)) {
          const x0 = x + at * charWidth;
          at += word.length;
          if (!word.trim()) continue;
          const x1 = x0 + word.length * charWidth;
          line.words.push({
            text: word,
            xMin: x0,
            yMin: line.yMin,
            xMax: x1,
            yMax: line.yMax,
          });
          line.xMin = Math.min(line.xMin, x0);
          line.xMax = Math.max(line.xMax, x1);
        }
      }
      const blocks: FlowBlock[] = [];
      // The last line of each block still being filled, the newest first.
      let open: { last: (typeof lines)[number]; block: FlowBlock }[] = [];
      for (const line of [...lines]
        .filter((l) => l.words.length)
        .sort((a, b) => a.yMin - b.yMin || a.xMin - b.xMin)) {
        const height = line.yMax - line.yMin;
        const under = open.find(
          ({ last }) =>
            Math.abs(last.size - line.size) < 0.5 &&
            Math.abs(last.xMin - line.xMin) < 2 * line.size &&
            line.yMin - last.yMax >= -0.5 * height &&
            line.baseline - last.baseline < BLOCK_PITCH * line.size,
        );
        if (under) {
          under.block.lines.push(line);
          under.last = line;
          continue;
        }
        const block: FlowBlock = { flow: 0, lines: [line] };
        blocks.push(block);
        open = [
          { last: line, block },
          ...open.filter(
            (o) => line.baseline - o.last.baseline < BLOCK_PITCH * line.size,
          ),
        ];
      }
      for (const line of turned) blocks.push({ flow: 0, lines: [line] });
      pages.push({ pageNumber: n, blocks });
      page.cleanup();
    }
    return { pageCount: doc.numPages, pages };
  } finally {
    await task.destroy().catch(() => {});
  }
}

/**
 * A PDF to Word flow extractor over {@link popplerFlowStandIn}; since
 * 2026-12-27 it reads drawn tables too, as the worker's own does.
 */
export async function flowStandIn(pdf: Uint8Array): Promise<FlowWithTables> {
  return flowInReadingOrder(await popplerFlowStandIn(pdf));
}
