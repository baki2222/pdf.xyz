/**
 * One PDF of the in-image proof (`./image-proof`): three pages in a print
 * colour, so that Ghostscript writes them anew, and a picture on each. It
 * copies the first, leaves out the second and still ends well,
 * and copies the third once it was made readable.
 */
import JSZip from "jszip";
import { PDFDocument, PDFName, type PDFArray } from "pdf-lib";
import type { PdfToSvgResultMeta } from "@/lib/jobs/pdf-to-svg-results";
import {
  pictureCopied,
  pictureLeftOut,
  pictureRepaired,
} from "../page-pictures/pictures-probe";

export async function lostPicturePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const one of [pictureCopied(), pictureLeftOut(), pictureRepaired()]) {
    const [page] = await doc.copyPages(await PDFDocument.load(one), [0]);
    doc.addPage(page!);
    page!.node.normalize();
    const contents = page!.node.lookup(PDFName.of("Contents")) as PDFArray;
    contents.push(
      doc.context.register(doc.context.stream("1 0 0 0 k 280 180 9 9 re f\n")),
    );
  }
  return doc.save({ useObjectStreams: false });
}

/** Which of the files in the ZIP have a picture, by the page. */
async function picturesByFile(bytes: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(bytes);
  const said: string[] = [];
  for (const [n, name] of Object.keys(zip.files).entries()) {
    const has = (await zip.file(name)!.async("string")).includes("<image ");
    said.push(`${n + 1}${has ? "" : " without"}`);
  }
  return said.join(", ");
}

/** The second page has to be left out and named, and only it. */
export async function lostPictureProblem(
  bytes: Uint8Array,
  found: PdfToSvgResultMeta | undefined,
): Promise<string | null> {
  if (found?.made.join() !== "1,3" || found.leftOut.unreadable.join() !== "2")
    return `pages ${found?.made.join()} were made, ${found?.leftOut.unreadable.join() || "none"} named`;
  if (found.compare) return `page ${found.compare.join()} is to be compared`;
  const pictures = await picturesByFile(bytes);
  return pictures === "1, 2" ? null : `pictures in files ${pictures}`;
}

/** Without the look at the pages: the second comes, and has no picture. */
export async function unseenPictureProblem(
  bytes: Uint8Array,
  found: PdfToSvgResultMeta | undefined,
): Promise<string | null> {
  if (found?.compare?.join() !== "1,2,3")
    return `page ${found?.compare?.join() || "none"} is to be compared, not all`;
  const pictures = await picturesByFile(bytes);
  return pictures === "1, 2 without, 3"
    ? null
    : `pictures in files ${pictures}`;
}
