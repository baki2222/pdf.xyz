// @native-canvas
/**
 * PDF to Markdown's output, byte for byte, against a file recorded with the
 * converter as it was BEFORE its reading was given to PDF to HTML and PDF to
 * EPUB too (b0e50838, 2026-12-23): a real PDF through the whole chain, with
 * both options on and off, plain and hostile. A change that means to move
 * Markdown's output records the file again and says so.
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { guidePdf } from "../../../e2e/reflow-fixture";
import { pdfToMarkdown } from "./pdf-to-markdown-read";

const legacy = async () =>
  (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as Pick<
    typeof import("pdfjs-dist"),
    "getDocument"
  >;

it("writes the same bytes as before the reading was shared", async () => {
  const golden = readFileSync("src/tests/golden/pdf-to-markdown.txt", "utf8");
  // It holds every kind of block, or it would prove little.
  for (const part of [
    "### ",
    "- A lamp",
    "3. Check",
    "| Tern",
    "**short",
    "*harbour",
    "](https",
  ])
    expect(golden).toContain(part);
  const out: string[] = [];
  for (const hostile of [false, true])
    for (const includePageHeadings of [true, false])
      for (const removeRepeatedLines of [true, false]) {
        const { markdown, formAnswers, ...facts } = await pdfToMarkdown(
          await guidePdf({ hostile, bookmarks: true }),
          { sourceName: "guide.pdf", includePageHeadings, removeRepeatedLines },
          legacy,
        );
        // Counted since 2026-12-28, after the file was recorded: no form here.
        expect(formAnswers).toBe(0);
        out.push(
          `=== hostile=${hostile} pages=${includePageHeadings} trim=${removeRepeatedLines}\n${JSON.stringify(facts)}\n${markdown}\n`,
        );
      }
  expect(out.join("\n")).toBe(golden.replace(/\r\n/g, "\n"));
});
