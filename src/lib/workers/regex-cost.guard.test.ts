// @vitest-environment node
/**
 * GUARD: no regular expression the worker can reach takes time that grows faster
 * than its input.
 *
 * The worker runs one job at a time on one thread. On 2026-12-23 a 62 KB
 * spreadsheet held it for seconds and a 246 KB one for longer than anybody
 * waited: the pattern that looked for `<worksheet …>` was tried again from every
 * `<`, and each try read on to the end. Nothing in the pattern looks wrong, and
 * every ordinary workbook passed.
 *
 * So the question is asked of EVERY pattern, found by walking what the worker
 * image starts (`src/tests/spawn-sites.ts`), and answered by counting V8's own
 * steps on hostile text built from the pattern (`src/tests/regex-meter.ts`), not
 * by a clock. A pattern that only ever reads text we wrote ourselves, or runs in
 * the child process that has its own time and memory limits, may stay slow: it is
 * named below with the reason, by file and by count, so that one more in the same
 * file goes red. The list is held in both directions.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  explodesOn,
  hasUnbounded,
  instrumented,
  regExpsIn,
  slowOn,
  stepsOn,
} from "@/tests/regex-meter";
import { samplesOf } from "@/tests/regex-samples";
import { discoverWorkerSpawnSites, rel, REPO_ROOT } from "@/tests/spawn-sites";

const OWN_FILE =
  "reads the output of a proof run at start-up, on a file this repository holds";
const SETTING = "reads one of the operator's own settings";
const CHILD =
  "runs in the child process that reads visitors' PDFs, which has its own limits (`./isolate`)";

const REPLY = "reads a model's answer, at most one call's output";
const PRINTED = "reads the character maps of a PDF the worker itself printed";

/** File → how many of its patterns are slow, and why each may be. */
const MAY_BE_SLOW: Readonly<Record<string, [count: number, why: string]>> = {
  "src/lib/workers/ai/anthropic.ts": [
    2,
    "one reads the AI provider's error message, a sentence, the other a setting",
  ],
  "src/lib/workers/ai/config.ts": [1, SETTING],
  "src/lib/workers/ai/openai.ts": [1, SETTING],
  "src/lib/workers/build-fingerprint.ts": [1, "reads our own build's file"],
  "src/lib/workers/lifecycle/policy.ts": [1, SETTING],
  "src/lib/workers/queue/redis-config.ts": [1, SETTING],
  "src/lib/workers/storage/s3-config.ts": [1, SETTING],
  "src/lib/jobs/chat-citations.ts": [
    1,
    `${REPLY}; and it goes over a space 80 times at most, however many there are`,
  ],
  "src/lib/pdf/markdown-to-pdf.ts": [
    1,
    "a heading's spaces: here it reads text a model translated, at most one job's allowance of characters",
  ],
  "src/lib/pdf/editor/content-stream.ts": [
    1,
    "trims a number this module has just written, four decimals long",
  ],
  "src/lib/workers/ooxml/sheet-cells.ts": [1, CHILD],
  // Reached since 2026-12-26 by Bank Statement to Excel's start-up proof,
  // which reads back the workbook of its own one-page PDF.
  "src/lib/workers/ooxml/sheet-read.ts": [7, OWN_FILE],
  "src/lib/workers/ooxml/workbook-read.ts": [2, OWN_FILE],
  "src/lib/workers/translate/page-map.ts": [1, REPLY],
  "src/lib/workers/chat-with-pdf/retrieval-capability.ts": [1, OWN_FILE],
  "src/lib/workers/office-conversion/sheet-setup-capability.ts": [2, OWN_FILE],
  "src/lib/workers/pdf-archive/docinfo-capability.ts": [2, OWN_FILE],
  "src/lib/workers/pdf-archive/docinfo-xmp.ts": [
    2,
    "reads the XMP Ghostscript wrote, where a document's own `<` is always `&lt;`",
  ],
  "src/lib/workers/pdf-archive/pdfa-markers.ts": [
    1,
    "the element form, in the XMP Ghostscript or this worker wrote, where a document's own `<` is always `&lt;`",
  ],
  "src/lib/workers/pdf-office-export/capability.ts": [6, OWN_FILE],
  "src/lib/workers/pdf-to-svg/proof.ts": [5, OWN_FILE],
  // Reached since 2026-12-27 by PDF to SVG's pages.
  "src/lib/pdf/ranges.ts": [
    1,
    "reads a typed page list, at most 200 characters (`pdf-to-svg-options.ts`)",
  ],
  "src/lib/workers/pdf-office-export/docx-read.ts": [10, OWN_FILE],
  "src/lib/workers/pdf-office-export/page-scan.ts": [1, CHILD],
  "src/lib/workers/pdf-office-export/pptx-inspect.ts": [3, OWN_FILE],
  // A slide this worker made of its own probe pages.
  "src/lib/workers/pdf-text/whole-words-capability.ts": [1, OWN_FILE],
  "src/lib/workers/pdf-text/parse.ts": [
    3,
    "reads pdftotext's XHTML: poppler closes every tag it opens, and writes a document's own `<` as `&lt;`",
  ],
  "src/lib/workers/translate/pdf-readers.ts": [3, PRINTED],
  "src/lib/workers/translate/pdf-render.ts": [
    2,
    "one reads our own renderer's error, the other a model's answer, at most one job's allowance of characters",
  ],
  "src/lib/workers/translate/radical-equivalents.ts": [2, PRINTED],
};

const graph = discoverWorkerSpawnSites().graph;
const patterns = graph.flatMap((file) =>
  regExpsIn(file, readFileSync(file, "utf8"))
    .filter((r) => hasUnbounded(r.source))
    .map((r) => ({ ...r, file: rel(file) })),
);
const slow = patterns.flatMap((r) => {
  const text = slowOn(r);
  return text === null ? [] : [{ ...r, text }];
});

const literal = (source: string, sticky = false) => ({
  source,
  flags: "",
  sticky,
});

describe("the worker's regular expressions take time in proportion to their input", () => {
  it("only the reviewed ones do not", () => {
    const counts = new Map<string, number>();
    for (const r of slow) counts.set(r.file, (counts.get(r.file) ?? 0) + 1);
    const wrong = [...new Set([...counts.keys(), ...Object.keys(MAY_BE_SLOW)])]
      .filter((f) => (counts.get(f) ?? 0) !== (MAY_BE_SLOW[f]?.[0] ?? 0))
      .map((f) => {
        const list = slow
          .filter((r) => r.file === f)
          .map((r) => `\n    line ${r.line}: /${r.source}/ on ${r.text} …`);
        return `${f}: ${counts.get(f) ?? 0} slow, ${MAY_BE_SLOW[f]?.[0] ?? 0} reviewed${list.join("")}`;
      });
    expect(
      wrong,
      "a pattern that can hold the worker. Scan by hand (`office-conversion/xlsx-page-setup.ts`), or bound what it repeats; list it only if a visitor's file cannot reach it",
    ).toEqual([]);
  });

  it("none at all, reviewed or not, is worse than one reading per character", () => {
    expect(
      slow
        .map((r) => ({ at: `${r.file}:${r.line}`, on: explodesOn(r) }))
        .filter((r) => r.on !== null),
    ).toEqual([]);
  });

  it("reads a plausible number of patterns, from the files that read visitors' files", () => {
    // Measured 2026-12-23: 449 modules, 280 or so patterns that repeat.
    expect(graph.length).toBeGreaterThan(300);
    expect(patterns.length).toBeGreaterThan(150);
    expect(patterns.length).toBeLessThan(1_500);
    const files = new Set(patterns.map((r) => r.file));
    for (const dir of ["epub", "html-render", "office-conversion", "pdf-text"])
      expect(
        [...files].filter((f) => f.startsWith(`src/lib/workers/${dir}/`)),
      ).not.toEqual([]);
  });
});

describe("the meter itself", () => {
  // The patterns this repository shipped and measured as slow, 2026-12-23.
  it.each([
    [
      "the worksheet root, on tags that never close",
      String.raw`<(?:([A-Za-z_][\w.-]*):)?worksheet\b[^>]*>`,
    ],
    ["white space before the end", String.raw`\s*(\/?>)$`],
    ["white space at the end of a line", String.raw`[\t ]+$`],
    [
      "an attribute with no value",
      String.raw`([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')`,
    ],
    ["two separators in one word", String.raw`\S*[/\\]\S*[/\\]\S*`],
    ["a comment that never ends", String.raw`\/\*[\s\S]*?\*\/`],
    ["a rule that never ends", String.raw`@page\b|@import[^;]*\bprint\b`],
    [
      "a value whose slash is also a piece of its own",
      String.raw`<meta\b((?:\s+[^\s>"'/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?|\s*\/)*)\s*>`,
    ],
    [
      "a stream that never ends, after an escape",
      String.raw`stream\r?\n([\s\S]*?)endstream`,
    ],
    [
      "a Markdown heading's spaces",
      String.raw`^(#{1,6})(?:[ ]+(.*?))?(?:[ ]+#+)?[ ]*$`,
    ],
    ["a code fence's spaces", "^```(?:json)?\\s*([\\s\\S]*?)\\s*```$"],
    [
      "white space at both ends of a quoted value",
      String.raw`part\s*=\s*(["'])\s*([^"']*?)\s*\1`,
    ],
    [
      "a word made of two others",
      String.raw`(?:[- ]?(?:Bold|Demi|DemiBold))+$`,
    ],
  ])("finds %s", (_, source) => {
    expect(slowOn(literal(source))).not.toBeNull();
  });

  it.each([
    ["a tag name", String.raw`<([a-zA-Z][\w:.-]*)`],
    ["a word", String.raw`\b[a-z]+\b`],
    ["separators with none between", String.raw`[/\\][^\s/\\]*[/\\]`],
    ["an anchored line", String.raw`^\s*\d+\.\s`],
    ["a run of blanks", String.raw`[ \t]{2,}`],
    ["a whole number", String.raw`^-?\d+(?:\.\d+)?$`],
  ])("passes %s", (_, source) => {
    expect(slowOn(literal(source))).toBeNull();
  });

  // Not slow, and said to be on 2026-12-28 in a CI run that had made much code
  // before: V8 had stopped optimising, and each takes many more steps then.
  it.each([
    [
      "a day and a month",
      String.raw`^\d{1,2}[ ./-]?x\p{L}*\.?(?:[ ./-]?\d{2,4})?$`,
      "iu",
    ],
    ["a month and a day", String.raw`^x\p{L}*\.? \d{1,2}(?:,? \d{4})?$`, "iu"],
    ["signs before a capital", String.raw`^[^\p{L}\p{N}]*\p{Lu}`, "u"],
    ["words, one at a time", "[^ ]+(?: [^ ]+)*", ""],
    ["a comment, or all that is left", String.raw`<!--[\s\S]*?(?:-->|$)`, ""],
  ])("passes %s", (_, source, flags) => {
    expect(slowOn({ source, flags, sticky: false })).toBeNull();
  });

  it("finds a start that reads far and matches little: the next one reads it again", () => {
    expect(slowOn(literal("a(?=[^b]*b)|a"))).not.toBeNull();
  });

  it("counts in the one state of V8 that nothing run before can change", () => {
    // Optimised, as in a new process, this is one step however long the text is.
    expect(
      stepsOn(String.raw`<!--[\s\S]*?(?:-->|$)`, "", "<!--".repeat(300)),
    ).toBeGreaterThan(1_200);
  });

  it("tells work that doubles, or is shared out three ways, from work that is only too much", () => {
    expect(explodesOn(literal(String.raw`x\s*([^"]*?)\s*"`))).not.toBeNull();
    expect(explodesOn(literal(String.raw`x\s*([^"]*)"`))).toBeNull();
    expect(explodesOn(literal(String.raw`x([^"]*?)\s*"`))).toBeNull();
    const styles = (words: string) => literal(`(?:[- ]?(?:${words}))+$`);
    expect(explodesOn(styles("Bold|Demi"))).toBeNull();
    expect(explodesOn(styles("Bold|Demi|DemiBold"))).not.toBeNull();
  });

  it("asks a sticky pattern only about the one place it is tried", () => {
    expect(slowOn(literal(String.raw`\s*=\s*`))).not.toBeNull();
    expect(slowOn(literal(String.raw`\s*=\s*`, true))).toBeNull();
    expect(slowOn(literal(String.raw`(?:a|a)*b`, true))).not.toBeNull();
  });

  it("makes texts that get as far as every repetition in a pattern", () => {
    const texts = samplesOf(
      String.raw`^a\r?\n(?:b|[#x])\*(c{2,}d)?\1\s*[^\]]*$`,
      "",
    ).map(({ front, piece }) => `${front}|${piece}`);
    // Into the group, past it whole, and past it left out.
    for (const text of ["a\nb*|c", "a\r\nb*|c", "a\nb*ccdccd| ", "a\nb*| "])
      expect(texts).toContain(text);
    expect(texts).toContain("|a\nb*");
    // Every pattern that repeats is given some.
    for (const r of patterns)
      expect(samplesOf(r.source, r.flags).length, r.source).toBeGreaterThan(0);
  });

  it("changes no answer by counting", () => {
    const texts = ["<a b='c'>", "x = 'y'", "aa  bb\n", "{2,}[/]", "a/b\\c"];
    for (const r of patterns) {
      const flags = r.flags;
      const plain = new RegExp(r.source, flags);
      const counted = new RegExp(instrumented(r.source), flags);
      for (const text of texts)
        expect(counted.exec(text), `/${r.source}/ on ${text}`).toEqual(
          plain.exec(text),
        );
    }
  });

  it("finds a pattern written as a literal, a string or a template", () => {
    const found = regExpsIn(
      path.join(REPO_ROOT, "made-up.ts"),
      'const a = /x+/gi; new RegExp("y*", "y"); RegExp(`<${name}\\\\s*>`);',
    );
    expect(found.map((r) => [r.source, r.flags, r.sticky])).toEqual([
      ["x+", "i", false],
      ["y*", "", true],
      ["<x\\s*>", "", false],
    ]);
  });
});
