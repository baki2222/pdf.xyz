/**
 * The worker image's Ghostscript and poppler, played for whole PDFs of the
 * pictures in this folder: which picture is left out is what the recordings
 * say of it, and a page is drawn as one of theirs, with the picture or without.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { inflateSync } from "node:zlib";
import { PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import type { PopplerExec } from "@/lib/workers/page-pictures/after-ghostscript";

const { pred } = JSON.parse(
  readFileSync(
    path.join(
      process.cwd(),
      "src/tests/fixtures/lost-pictures/recordings.json",
    ),
    "utf8",
  ),
) as { pred: Record<"before" | "pdfa", { said: string; page: string }> };

/** The pictures of one page, by the name it gives them. */
function picturesOf(doc: PDFDocument, page: number) {
  const names = doc
    .getPage(page - 1)
    .node.Resources()
    ?.lookupMaybe(PDFName.of("XObject"), PDFDict);
  return (names?.keys() ?? []).flatMap((name) => {
    const one = names!.lookup(name);
    return one instanceof PDFRawStream &&
      one.dict.get(PDFName.of("Subtype")) === PDFName.of("Image")
      ? [{ one, remove: () => names!.delete(name) }]
      : [];
  });
}

/** Takes out what Ghostscript would leave out, and gives its words about it. */
export function leaveOutPictures(doc: PDFDocument): string {
  let said = "";
  for (let page = 1; page <= doc.getPageCount(); page += 1)
    for (const { one, remove } of picturesOf(doc, page)) {
      const wrongColumns = String(one.dict.get(PDFName.of("DecodeParms")));
      const bare =
        one.dict.get(PDFName.of("Filter")) === PDFName.of("JPXDecode") &&
        !one.dict.has(PDFName.of("ColorSpace"));
      if (!bare && !wrongColumns.includes("/Columns 190")) continue;
      remove();
      said = pred.pdfa.said;
    }
  return said;
}

export const playedPoppler: PopplerExec = async (command, args) => {
  const doc = await PDFDocument.load(readFileSync(args.at(-1)!));
  if (command === "pdfimages")
    return {
      stdout: Buffer.from(
        doc
          .getPages()
          .flatMap((_, n) =>
            picturesOf(doc, n + 1).map(({ one }) => {
              const side = (name: string) =>
                String(one.dict.get(PDFName.of(name)));
              return `   ${n + 1}     0 image  ${side("Width")}  ${side("Height")}  rgb     3   8  image  no`;
            }),
          )
          .join("\n"),
      ),
    };
  const page = Number(args[args.indexOf("-f") + 1]);
  const side = picturesOf(doc, page).length > 0 ? pred.before : pred.pdfa;
  return { stdout: inflateSync(Buffer.from(side.page, "base64")) };
};
