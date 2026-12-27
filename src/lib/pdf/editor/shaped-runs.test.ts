// @native-canvas
import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import printed from "@/tests/fixtures/named-letters/lines.json";
import { INDIC_LINES, indicFile, type IndicFile } from "@/tests/indic-lines";
import { pageOf, says } from "@/tests/named-letters-page";
import { legacyReader as legacy } from "@/tests/redact-page";
import { exportEditedPdf, readExportFrames } from "../editor-export";
import { loadPdf } from "../engine";
import { loadPdfLib } from "../pdf-lib";
import { SHAPED } from "../shaped-text";
import { extractPdfTextItems } from "../text";
import { analyzePage } from "./page-content";
import { openRunStyles } from "./run-styles";
import { placeRuns, textEditFromRun, type TextRun } from "./runs";
import { shapedRefusal, SHAPES_NOT_LETTERS } from "./shaped-runs";

/**
 * Which text Edit PDF does not offer to retype.
 *
 * Until 2026-12-27 a line of Bengali from Word, Chrome or Writer opened with
 * letters missing or out of order, and Apply wrote it back like that.
 */
async function read(bytes: Uint8Array) {
  const [frame] = await readExportFrames(bytes);
  const { pages } = await extractPdfTextItems(bytes, legacy);
  const items = pages[0]!.drawn.map((item) => ({
    str: String(item.str ?? ""),
    transform: item.transform as number[],
    width: item.width as number,
  }));
  const styles = await openRunStyles(bytes);
  const all = placeRuns(0, items, frame!).map((run) => ({
    run,
    style: styles.style(0, run),
  }));
  const refused = all.filter((r) => r.style.refusal !== null);
  for (const { style } of refused)
    expect(style.refusal).toBe(SHAPES_NOT_LETTERS);
  const strs = (list: typeof all) => list.map(({ run }) => run.str);
  return {
    all,
    refused: strs(refused),
    offered: strs(all.filter((r) => r.style.refusal === null)),
  };
}

const fixture = (name: string) =>
  new Uint8Array(readFileSync(`src/tests/fixtures/${name}.pdf`));

describe("text that is stored as shapes", () => {
  it.each([
    ["Chrome", fixture("named-letters/bengali"), ["\0ম", "িদ", "ের"]],
    ["Writer", indicFile("writer-bengali"), ["\u000e", "হি\u0003", "%"]],
    ["Word", indicFile("word-bengali"), ["ক", "োন কলম এক শ", "োটি শখ"]],
    ["Word, with a reph", indicFile("word-reph"), ["বর্ণ িত"]],
  ] as const)("%s: is not offered", async (_, bytes, strs) => {
    const { refused, offered } = await read(bytes);
    for (const str of strs) {
      expect(refused).toContain(str);
      expect(offered).not.toContain(str);
    }
  });

  /** Without spaces: a file may have none where one is seen. */
  const close = (text: string) => text.normalize("NFC").replace(/\s+/gu, "");
  const typed: [string, Uint8Array, readonly string[]][] = [
    ["bengali", fixture("named-letters/bengali"), printed.bengali],
    ["hindi", fixture("named-letters/hindi"), printed.hindi],
    ...(["word-bengali", "writer-bengali", "chrome-noto"] as IndicFile[]).map(
      (name): [string, Uint8Array, readonly string[]] => [
        name,
        indicFile(name),
        INDIC_LINES[name],
      ],
    ),
  ];
  it.each(typed)(
    "%s: what is offered is what was typed",
    async (name, bytes, lines) => {
      const { offered, refused } = await read(bytes);
      const text = close(lines.join(""));
      expect(offered.filter((str) => !text.includes(close(str)))).toEqual([]);
      expect(refused.length).toBeGreaterThan(5);
      if (name !== "word-bengali") expect(offered.length).toBeGreaterThan(20);
    },
  );

  const line = (inside: string) => `BT /F 20 Tf 20 50 Td ${inside} ET`;
  const pageRuns = async (inside: string) =>
    read(await pageOf(line(inside), undefined, { s: " ", k: "ক", i: "ি" }));

  it("each reason counts by itself", async () => {
    // A shape without a letter.
    expect((await pageRuns("(kx) Tj")).refused).toEqual(["ক\0"]);
    // A vowel sign before its letter, inside a line.
    expect((await pageRuns("(mk ik) Tj")).refused).toEqual(["মক িক"]);
    // A sign without its letter.
    expect((await pageRuns("(um) Tj")).refused).toEqual(["ূম"]);
    // A cluster that the file says is something else.
    expect((await pageRuns(`${says("ল্ক")} (k) Tj EMC`)).refused).toEqual([
      "ক",
    ]);
    // A letter that is called a space, after it.
    expect((await pageRuns("(ks) Tj")).refused).toEqual(["ক"]);
    // And before it: "ক" stands over the first half of that letter.
    const before = "/Span BMC [(k) 300 (s)] TJ EMC /Span BMC (m) Tj EMC";
    expect((await pageRuns(before)).refused).toEqual(["ক", "ম"]);
  });

  it("control: the same letters without any of them are offered", async () => {
    for (const [inside, str] of [
      ["(mk mk) Tj", "মক মক"],
      ["(mu) Tj", "মূ"],
      [`${says("ক")} (k) Tj EMC`, "ক"],
      // A Latin name says nothing of an Indian letter.
      [`${says("k")} (A) Tj EMC`, "A"],
    ] as const)
      expect((await pageRuns(inside)).offered).toEqual([str]);
  });

  it("control: Russian is offered, and English beside Bengali", async () => {
    const russian = await pageOf(line("(abca bcab) Tj"), undefined, {
      a: "м",
      b: "ы",
      c: "й",
    });
    expect((await read(russian)).offered).toEqual(["мыйм ыймы"]);
    const { offered } = await read(fixture("bangla-text/translate-job-bn"));
    expect(offered).toContain("Page 1");
    expect(offered).toContain("owed text, not the original layout");
  });

  it("Apply refuses it too, and makes no file", async () => {
    const bytes = indicFile("word-bengali");
    const { all } = await read(bytes);
    const { run, style } = all.find(({ run: r }) => r.str.startsWith("োন"))!;
    const edit = textEditFromRun("e", run, style, "নতুন");
    await expect(exportEditedPdf(bytes, [edit])).rejects.toThrow(
      SHAPES_NOT_LETTERS,
    );
  });
});

describe("the PDFs in this repository", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? walk(`${dir}/${e.name}`)
        : e.name.endsWith(".pdf")
          ? [`${dir}/${e.name}`]
          : [],
    );

  it("English and all other text that is not shaped is still offered", async () => {
    const lib = await loadPdfLib();
    const seen = { files: 0, latin: 0 };
    const refused: string[] = [];
    for (const file of ["src", "e2e", "docs", "public"].flatMap(walk)) {
      const bytes = new Uint8Array(readFileSync(file));
      let runs: TextRun[];
      let page;
      try {
        const { pages } = await extractPdfTextItems(bytes, legacy);
        const [frame] = await readExportFrames(bytes);
        runs = placeRuns(0, pages[0]!.drawn as never, frame!);
        page = analyzePage(lib, (await loadPdf(bytes)).getPage(0));
      } catch {
        continue; // Locked or damaged on purpose.
      }
      seen.files++;
      if (runs.some(({ str }) => SHAPED.test(str))) continue;
      for (const run of runs) {
        if (/\p{Script=Latin}/u.test(run.str)) seen.latin++;
        if (shapedRefusal(lib, page, run)) refused.push(`${file}: ${run.str}`);
      }
    }
    expect(seen.files).toBeGreaterThan(100);
    expect(seen.latin).toBeGreaterThan(300);
    expect(refused).toEqual([]);
  }, 120_000);
});
