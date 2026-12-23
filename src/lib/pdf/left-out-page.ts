import type { PDFFont, PDFPage } from "pdf-lib";
import { loadPdfLib } from "./pdf-lib";
import { wrapTextLine } from "./text-wrap";
import { embedDrawingFont } from "./unicode-font";

/**
 * A short PDF that says what a joined PDF does NOT hold (audit
 * webpage-to-pdf#6): each web address that is missing, and why. Whoever
 * opens the file later has no page of ours beside it to say so.
 */

/** The page's heading, and its bookmark in the joined PDF. */
export const LEFT_OUT_TITLE = "Not in this PDF";

export interface LeftOutEntry {
  /** What is missing, as the reader knows it: an address. */
  name: string;
  reason: string;
}

const MARGIN = 56;
const HEADING = 20;
const NAME = 11;
const REASON = 10;
const LEADING = 1.45;
const GAP = 12;

/** Text a face that cannot draw it is asked for: Latin-1, or "?". */
const latinOnly = (text: string) =>
  text.replace(/[^\x20-\x7e\xa0-\xff]/gu, "?");
/** `https://\u09ac.example/\u0995` as the network spells it: `https://xn--…/%E0…`. */
function asciiAddress(name: string): string {
  if (/\s/.test(name)) return name;
  for (const address of [name, `https://${name}`])
    try {
      return new URL(address).href;
    } catch {
      // Not an address as it stands.
    }
  return name;
}
const oneLine = (text: string) => text.replace(/[\s\p{Cc}]+/gu, " ").trim();

export async function leftOutPdf(
  entries: readonly LeftOutEntry[],
  intro: string,
  /** The page before it, so the last page is the size of the rest. */
  size: { width: number; height: number },
  /** Said after the entries: what is missing beyond them. */
  end = "",
): Promise<Uint8Array> {
  const { PDFDocument, rgb } = await loadPdfLib();
  const doc = await PDFDocument.create();
  // Never narrower than a postcard, and never one long page tall.
  const width = Math.min(1224, Math.max(300, size.width));
  const height = Math.min(1224, Math.max(400, size.height));
  const inner = width - 2 * MARGIN;

  let shown = entries.map(({ name, reason }) => ({
    name: oneLine(name),
    reason: oneLine(reason),
  }));
  const corpus = () => [
    intro,
    end,
    ...shown.flatMap((e) => [e.name, e.reason]),
  ];
  let font: PDFFont;
  try {
    font = await embedDrawingFont(doc, corpus(), "sans");
  } catch {
    // No one face for all the names (two scripts, or one we do not ship), or
    // its font did not download: the page still names every entry. An address
    // has a plain spelling that names the same page; only words that are no
    // address get "?" for what cannot be drawn.
    shown = shown.map((e) => ({
      name: latinOnly(
        latinOnly(e.name) === e.name ? e.name : asciiAddress(e.name),
      ),
      reason: latinOnly(e.reason),
    }));
    font = await embedDrawingFont(doc, corpus(), "sans");
  }
  const bold = await embedDrawingFont(doc, [LEFT_OUT_TITLE], "sans-bold");
  const ink = rgb(0.1, 0.1, 0.1);
  const soft = rgb(0.35, 0.35, 0.35);

  let page: PDFPage = doc.addPage([width, height]);
  let y = height - MARGIN - HEADING;
  page.drawText(LEFT_OUT_TITLE, {
    x: MARGIN,
    y,
    size: HEADING,
    font: bold,
    color: ink,
  });
  y -= GAP;
  const write = (text: string, fontSize: number, color: typeof ink) => {
    for (const line of wrapTextLine(text, font, inner, fontSize)) {
      y -= fontSize * LEADING;
      if (y < MARGIN) {
        page = doc.addPage([width, height]);
        y = height - MARGIN - fontSize;
      }
      page.drawText(line, { x: MARGIN, y, size: fontSize, font, color });
    }
  };
  write(intro, REASON, soft);
  for (const { name, reason } of shown) {
    y -= GAP;
    write(name, NAME, ink);
    write(reason, REASON, soft);
  }
  if (end !== "") {
    y -= GAP;
    write(end, REASON, soft);
  }
  return doc.save();
}
