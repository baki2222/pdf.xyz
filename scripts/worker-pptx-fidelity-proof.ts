/**
 * `pnpm worker:pptx-fidelity-proof` — PDF to PowerPoint's round trip, inside
 * the built worker image: each generated fixture through the real engine
 * (poppler's pdftotext, pdf.js), the deck back to PDF through the real
 * LibreOffice runner PowerPoint to PDF uses, and the pages compared. The
 * text-only deck the tool shipped until 2026-10-10 and a blank deck must both
 * FAIL the same bound. A damaged fixture (pdf-lib cannot load it) must be
 * rebuilt by the image's own qpdf, through the Repair PDF engine, and
 * converted faithfully. A page of paragraphs must keep its line breaks. See `src/lib/workers/pdf-office-export/fidelity-proof.ts`.
 *
 * Exit codes: 0 = proven; 1 = a check failed; 2 = an engine is not available
 * in this image. Run by `.github/workflows/container.yml`; no secret, queue,
 * store, or user document is touched, and nothing it prints is document text.
 */
import { runPptxFidelityProof } from "@/lib/workers/pdf-office-export/fidelity-proof";
import {
  provesPptxCommonSlideSize,
  provesPptxNativeShapes,
  provesPptxParagraphsAndLinks,
  provesPptxRightToLeft,
} from "@/lib/workers/pdf-office-export/capability";
import { pdfOfficeExportDeps } from "@/lib/workers/pdf-office-export/native";
import { nativeOfficeConversionDeps } from "@/lib/workers/office-conversion/native";
import {
  junkAfterEofPdf,
  paragraphsPdf,
  PPTX_FIDELITY_FIXTURES,
} from "@/tests/pptx-fidelity-fixtures";
import { pptxTextOnly20261010 } from "@/tests/pptx-text-only-2026-10-10";

async function main(): Promise<number> {
  const exportDeps = pdfOfficeExportDeps(process.env);
  const libreoffice = nativeOfficeConversionDeps(process.env).libreoffice;
  if (!exportDeps.extract || !libreoffice || !exportDeps.repairPdf) {
    console.log(
      `CANNOT CONCLUDE — ${!exportDeps.extract ? "pdftotext" : !libreoffice ? "LibreOffice" : "qpdf (the repair engine)"} is not available in this image.`,
    );
    return 2;
  }
  const fixtures = await Promise.all(
    PPTX_FIDELITY_FIXTURES.map(async (build) => {
      const f = await build();
      return { name: f.name, pdf: f.pdf };
    }),
  );
  const paragraphPage = await paragraphsPdf();
  const result = await runPptxFidelityProof({
    exportDeps,
    toPdf: (pptx) => libreoffice.convertToPdf(pptx, "fidelity-proof.pptx"),
    fixtures,
    // A committed fixture that pdf-lib cannot load: 25 bytes after %%EOF.
    damaged: {
      name: `${fixtures[0]!.name} (junk after %%EOF)`,
      pdf: junkAfterEofPdf(fixtures[0]!.pdf),
      source: fixtures[0]!,
    },
    paragraphs: {
      name: paragraphPage.name,
      pdf: paragraphPage.pdf,
      lines: Object.values(paragraphPage.lines).flat(),
    },
    textOnlyDeck: (pages) => pptxTextOnly20261010(pages),
    blankDeck: (pageCount) =>
      pptxTextOnly20261010(
        Array.from({ length: pageCount }, (_, i) => ({
          pageNumber: i + 1,
          text: "",
          characterCount: 0,
        })),
      ),
  });
  for (const line of result.lines) console.log(line);
  // Audit wave 2 pdf-to-powerpoint#3: the heartbeat's pptxCommonSlideSize,
  // on the image's own pdftotext and page reader (a portrait cover and
  // three wide pages must give a deck of the wide pages' size).
  const slideSize = await provesPptxCommonSlideSize(exportDeps);
  console.log(
    `slide size from the pages most of them share (pptxCommonSlideSize): ${slideSize ? "yes" : "NO"}`,
  );
  // Audit wave 2 pdf-to-powerpoint#5 and #8: a wrapped paragraph is one
  // text box, a web link and the title are in the deck.
  const paragraphs = await provesPptxParagraphsAndLinks(exportDeps);
  console.log(
    `paragraphs in one box, links and title kept (pptxParagraphsAndLinks): ${paragraphs ? "yes" : "NO"}`,
  );
  // Plain drawing as shapes: a box, a line, a gradient, a page of one colour.
  const shapes = await provesPptxNativeShapes(exportDeps);
  console.log(
    `plain boxes and lines as shapes (pptxNativeShapes): ${shapes ? "yes" : "NO"}`,
  );
  // Arabic with a date and a code in it, and a table (2026-12-27).
  const arabic = await provesPptxRightToLeft(exportDeps);
  console.log(
    `Arabic in reading order, held at the right (pptxRightToLeft): ${arabic ? "yes" : "NO"}`,
  );
  const ok = result.ok && slideSize && paragraphs && shapes && arabic;
  console.log(ok ? "PROVEN" : "FAIL");
  return ok ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.log(`FAIL — ${(error as Error).message.split("\n")[0]}`);
    process.exit(1);
  },
);
