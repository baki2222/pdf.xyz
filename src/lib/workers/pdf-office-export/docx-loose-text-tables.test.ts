// @native-canvas
/**
 * Audit wave 2 pdf-to-word#2, second slice (2026-11-29): a table with no
 * column of figures of only THREE rows, and one whose LAST column holds
 * short descriptions, come through as Word tables (`isTextTable` in
 * `../pdf-text/table-grid`). Until now both were tabbed rows: the rule
 * needed four rows and every entry three words or fewer.
 *
 * Read at the point of consumption: the probe PDF through the real engine,
 * the .docx unzipped and `word/document.xml` parsed here for its `w:tbl`,
 * `w:tr` and `w:tc` elements and each cell's text, independently of
 * `./docx-structure` (which the probe itself reads with). Only the
 * stand-in extractor runs here (`flowStandIn`); the image's poppler answers
 * in the daemon's start-up probe, owed after the publish workflow ships the
 * image.
 */
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { flowStandIn } from "@/tests/poppler-flow-standin";
import { flowPageText } from "../pdf-text/flow";
import {
  DOCX_LOOSE_TEXT_TABLES_PROBE,
  docxLooseTextTablesProbePdf,
  docxLooseTextTablesProblem,
  provesDocxTextTablesLoose,
} from "./capability";
import { PDF_TO_WORD_TOOL, runPdfOfficeExport } from "./engine";
import { scanPdfPages } from "./page-scan";

const PROBE_DEPS = { extractFlow: flowStandIn, scanPages: scanPdfPages };
const TIMEOUT_MS = 30_000;

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

async function tablesInDocumentXml(docx: Uint8Array): Promise<string[][][]> {
  const zip = await JSZip.loadAsync(docx);
  const xml = await zip.file("word/document.xml")!.async("string");
  const textOf = (frag: string) =>
    [...frag.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)]
      .map((m) => decode(m[1]!))
      .join("");
  return [...xml.matchAll(/<w:tbl>([\s\S]*?)<\/w:tbl>/g)].map((t) =>
    [...t[1]!.matchAll(/<w:tr(?:\s[^>]*)?>([\s\S]*?)<\/w:tr>/g)].map((r) =>
      [...r[1]!.matchAll(/<w:tc>([\s\S]*?)<\/w:tc>/g)].map((c) =>
        textOf(c[1]!),
      ),
    ),
  );
}

describe("three-row tables and a last column of descriptions (pdf-to-word#2, second slice)", () => {
  it(
    "document.xml holds both tables, each row and cell the page's text; the heading between them stays outside",
    async () => {
      const pdf = await docxLooseTextTablesProbePdf();
      const out = await runPdfOfficeExport(PDF_TO_WORD_TOOL, pdf, PROBE_DEPS);
      if (!out.ok) throw new Error(`${out.kind}: ${out.message}`);
      const tables = await tablesInDocumentXml(out.output);
      const p = DOCX_LOOSE_TEXT_TABLES_PROBE;
      expect(tables).toEqual([
        p.short.map((r) => [...r]),
        p.described.map((r) => [...r]),
      ]);
      const xml = await (
        await JSZip.loadAsync(out.output)
      )
        .file("word/document.xml")!
        .async("string");
      expect(xml.replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, "")).toContain(
        p.sentence,
      );
    },
    TIMEOUT_MS,
  );

  it(
    "the start-up proof is true for the engine in this tree, and its check finds nothing",
    async () => {
      await expect(provesDocxTextTablesLoose(PROBE_DEPS)).resolves.toBe(true);
      const pdf = await docxLooseTextTablesProbePdf();
      const out = await runPdfOfficeExport(PDF_TO_WORD_TOOL, pdf, PROBE_DEPS);
      if (!out.ok) throw new Error(out.message);
      const flow = await flowStandIn(pdf);
      await expect(
        docxLooseTextTablesProblem(out.output, flow.pages.map(flowPageText)),
      ).resolves.toBeNull();
    },
    TIMEOUT_MS,
  );

  it(
    "NEGATIVE: no extractor or no page reader answers false",
    async () => {
      await expect(
        provesDocxTextTablesLoose({ ...PROBE_DEPS, extractFlow: undefined }),
      ).resolves.toBe(false);
      await expect(
        provesDocxTextTablesLoose({ ...PROBE_DEPS, scanPages: undefined }),
      ).resolves.toBe(false);
    },
    TIMEOUT_MS,
  );
});
