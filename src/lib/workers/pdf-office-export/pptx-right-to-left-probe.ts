/**
 * Does THIS worker image's PDF to PowerPoint have a page of Arabic in reading
 * order (2026-12-27, heartbeat key `pptxRightToLeft`)? The page is the one PDF
 * to Word is asked about (`./right-to-left-probe`), which brings its own font.
 *
 * An image before this key gives every line back to front.
 */
import JSZip from "jszip";
import { inspectPptxPackage } from "./pptx-inspect";
import { DOCX_RIGHT_TO_LEFT_PROBE } from "./right-to-left-probe";

const EMU = 12_700;
/** Where the page's sentence ends, in points: 540 (`docxRightToLeftProbePdf`). */
const RIGHT_EDGE = 540;
/** One in this many points off is seen by nobody. */
const NEAR = 2;
const FROM_RIGHT = /\p{Script=Arabic}/u;

/** What stands between each `open` and the `close` after it. */
const between = (xml: string, open: string, close: string): string[] =>
  xml
    .split(open)
    .slice(1)
    .map((part) => part.split(close)[0]!);

/**
 * Why `pptx` is NOT the probe's page, or null when it is; one reason each, so
 * that each negative control fails on its own check:
 *   1. "package": PowerPoint could refuse it (`inspectPptxPackage`);
 *   2. "words": a line is not there as it was typed;
 *   3. "side": one with Arabic letters does not run from the right, or is not
 *      held at the right edge of its box;
 *   4. "edge": the sentence's box does not end where the page's line does;
 *   5. "date": the date is in a run in Arabic, where PowerPoint would turn it
 *      round, or the words are in one that is not.
 */
export async function pptxRightToLeftProblem(
  pptx: Uint8Array,
): Promise<string | null> {
  if ((await inspectPptxPackage(pptx)).problems.length > 0) return "package";
  const zip = await JSZip.loadAsync(pptx);
  const slide = await zip.file("ppt/slides/slide1.xml")?.async("string");
  const boxes = between(slide ?? "", "<p:sp>", "</p:sp>")
    .map((xml) => ({
      xml,
      runs: between(xml, "<a:r>", "</a:r>").map((run) => ({
        language: /<a:rPr lang="([a-zA-Z-]{2,8})"/.exec(run)?.[1] ?? "",
        text: between(run, "<a:t>", "</a:t>").join(""),
      })),
    }))
    .map((box) => ({ ...box, text: box.runs.map((r) => r.text).join("") }))
    .filter(({ text }) => text.trim() !== "");
  const { sentence, date, rows } = DOCX_RIGHT_TO_LEFT_PROBE;
  const typed = [sentence, ...rows.flat()];
  if (
    JSON.stringify(boxes.map((b) => b.text).sort()) !==
    JSON.stringify([...typed].sort())
  )
    return "words";
  const arabic = boxes.filter(({ text }) => FROM_RIGHT.test(text));
  if (!arabic.every(({ xml }) => /<a:pPr algn="r" rtl="1"/.test(xml)))
    return "side";
  const own = boxes.find(({ text }) => text === sentence)!;
  const [x, width] = [/<a:off x="(-?\d+)"/, /<a:ext cx="(\d+)"/].map((at) =>
    Number(at.exec(own.xml)?.[1]),
  );
  if (!(Math.abs((x! + width!) / EMU - RIGHT_EDGE) <= NEAR)) return "edge";
  const dated = own.runs.filter((r) => r.text.includes(date));
  return dated.length === 1 &&
    dated[0]!.language.startsWith("en") &&
    own.runs.every(
      (r) => !FROM_RIGHT.test(r.text) || r.language.startsWith("ar"),
    )
    ? null
    : "date";
}
