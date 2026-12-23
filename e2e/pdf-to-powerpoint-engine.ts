/**
 * `tsx e2e/pdf-to-powerpoint-engine.ts <in.pdf> <out.pptx>`: PDF to
 * PowerPoint's real engine, for `pdf-to-powerpoint.spec.ts`. With one .pptx,
 * prints what the deck reader finds in it as JSON. A process of its
 * own because Playwright compiles a spec to CommonJS, where the page reader's
 * `import.meta` does not parse. pdftotext, which only classifies the file, is
 * stood in for: CI's browser job does not have it.
 */
import { readFile, writeFile } from "node:fs/promises";
import { runPdfOfficeExport } from "../src/lib/workers/pdf-office-export/engine";
import { pdfOfficeExportDeps } from "../src/lib/workers/pdf-office-export/native";
import { readDeck } from "../src/tests/pptx-deck-read";

async function main() {
  const [input, output] = process.argv.slice(2);
  if (!output) {
    const deck = await readDeck(new Uint8Array(await readFile(input!)));
    const { texts, links } = deck.slides[0]!;
    const { title } = deck.properties;
    process.stdout.write(JSON.stringify({ texts, links, title }));
    return;
  }
  const run = await runPdfOfficeExport(
    "pdf-to-powerpoint",
    new Uint8Array(await readFile(input!)),
    {
      ...pdfOfficeExportDeps(),
      extract: async () => ({
        pageCount: 1,
        pages: [{ pageNumber: 1, text: "text", characterCount: 4 }],
        text: "text",
        characterCount: 4,
        hasText: true,
      }),
    },
  );
  if (!run.ok) throw new Error(run.message);
  await writeFile(output!, run.output);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
