/**
 * `pnpm worker:indic-words-proof`: words in Indian scripts, whole, by the
 * REAL poppler of the image it runs in (2026-12-27). The unit suites have that
 * poppler's recorded answers to eleven pages; here it answers itself:
 *
 *  1. `provesIndicWords` on the worker's own deps, the heartbeat's
 *     `indicWords`: a small Bengali page through PDF to Word and PDF to Excel;
 *  2. every recorded page (`src/tests/fixtures/cut-words`): poppler still gives
 *     the words that were recorded, in both of its ways, and no more of the
 *     typed words are cut after the rule than the suite allows;
 *  3. every PDF among the test files, and of the folders named as arguments:
 *     without a letter of an Indian script the answer is the same bytes; with
 *     one, the page has the letters it had. How many words became how many is
 *     printed for each that changed, with the time the rule took.
 *
 * Exit codes: 0 = proven; 1 = a check failed; 2 = there is no pdftotext here.
 * Run by `.github/workflows/container.yml`. No secret, queue, store or user
 * document is touched, and it prints file names and counts.
 */
import { execFile } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { inTurns } from "@/lib/workers/breathe";
import { pdfOfficeExportDeps } from "@/lib/workers/pdf-office-export/native";
import { readDrawnGlyphs } from "@/lib/workers/pdf-text/drawn-glyphs";
import {
  pdfTextArgs,
  probePdfTextFromConfig,
} from "@/lib/workers/pdf-text/native";
import { resolveNativePdfTextConfig } from "@/lib/workers/pdf-text/native-config";
import { wholeWords } from "@/lib/workers/pdf-text/whole-words";
import { provesIndicWords } from "@/lib/workers/pdf-text/whole-words-capability";
import { joinLayoutPages } from "@/lib/workers/pdf-text/whole-words-layout";
import {
  cutWordsPages,
  missingFrom,
  STILL_CUT,
  STILL_CUT_IN_LAYOUT,
  typedWords,
  wordsOf,
} from "@/tests/cut-words";

const FIXTURES = "src/tests/fixtures";
/** Fewer PDFs than this, and the test files are not in the image. */
const FEWEST_PDFS = 150;
const INDIC = /[\u0900-\u0dff]/u;

const run = promisify(execFile);
const wordsIn = (text: string) => text.split(/\s+/).filter(Boolean);
const letters = (words: readonly string[]) =>
  [...words.join("")].sort().join("");
const texts = (xhtml: string) => wordsOf(xhtml).map((w) => w.text);

async function main(): Promise<number> {
  const binary = probePdfTextFromConfig(
    resolveNativePdfTextConfig(process.env),
  );
  if (!binary) {
    console.log("CANNOT CONCLUDE: pdftotext is not available here.");
    return 2;
  }
  const ask = async (mode: "bbox" | "layout", file: string) =>
    (
      await run(binary, pdfTextArgs(mode, file), {
        maxBuffer: 256 * 1024 * 1024,
        timeout: 120_000,
      })
    ).stdout;
  const whole = (xhtml: string, bytes: Uint8Array) =>
    wholeWords(xhtml, bytes, {
      deadline: Date.now() + 60_000,
      read: readDrawnGlyphs,
    });
  let ok = true;

  const proven = await provesIndicWords(pdfOfficeExportDeps(process.env));
  console.log(`provesIndicWords: ${proven}`);
  ok &&= proven;

  const pages = cutWordsPages();
  for (const page of pages) {
    const xhtml = await ask("bbox", page.file);
    const layout = await ask("layout", page.file);
    const same =
      JSON.stringify(wordsOf(xhtml)) === JSON.stringify(wordsOf(page.xhtml)) &&
      layout === page.layout;
    const answer = await whole(xhtml, page.bytes);
    const text = await inTurns(joinLayoutPages(layout, answer.pages));
    const typed = typedWords(page.typed ?? []);
    const cut = (words: readonly string[]) => missingFrom(typed, words).length;
    const left = cut(texts(answer.xhtml));
    const leftInLayout = cut(wordsIn(text));
    console.log(
      `${page.name}: poppler ${same ? "answers as recorded" : "ANSWERS OTHERWISE"}; of ${typed.length} typed words ${cut(texts(xhtml))} cut, now ${left}; in -layout ${cut(wordsIn(layout))}, now ${leftInLayout}`,
    );
    ok &&=
      same &&
      left <= (STILL_CUT[page.name]?.length ?? 0) &&
      leftInLayout <= (STILL_CUT_IN_LAYOUT[page.name] ?? 0);
  }
  ok &&= pages.length > 0;

  let read = 0;
  let refused = 0;
  let changed = 0;
  for (const folder of [FIXTURES, ...process.argv.slice(2)]) {
    if (!existsSync(folder)) throw new Error(`there is no folder ${folder}`);
    const names = (readdirSync(folder, { recursive: true }) as string[])
      .filter((name) => name.endsWith(".pdf"))
      .sort();
    for (const name of names) {
      const file = path.join(folder, name);
      const xhtml = await ask("bbox", file).catch(() => null);
      if (xhtml === null) {
        refused += 1;
        continue;
      }
      read += 1;
      const began = performance.now();
      const answer = await whole(xhtml, new Uint8Array(readFileSync(file)));
      const took = Math.round(performance.now() - began);
      const before = texts(xhtml);
      const after = texts(answer.xhtml);
      const has = before.some((w) => INDIC.test(w));
      const good = has
        ? letters(before) === letters(after)
        : answer.xhtml === xhtml;
      ok &&= good;
      if (answer.xhtml !== xhtml) changed += 1;
      if (answer.xhtml !== xhtml || !good)
        console.log(
          `  ${name}: ${before.length} words, now ${after.length}, ${took} ms${good ? "" : ": WRONG"}`,
        );
    }
  }
  console.log(
    `${read} PDFs read, ${refused} that poppler does not open, ${changed} changed`,
  );
  ok &&= read >= FEWEST_PDFS && changed > 0;
  console.log(ok ? "PROVEN" : "FAIL");
  return ok ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.log(`FAIL: ${(error as Error).message.split("\n")[0]}`);
    process.exit(1);
  },
);
