/**
 * Every page of this repository that a real reader or its stand-in read with
 * `pdftotext -bbox-layout`, found by its shape: a string of that XHTML in a
 * module of `src/tests`, or a packed page (`./captured-pages`) in a `.json`
 * there. A recording added to either is in this list with nothing typed here.
 *
 * PDF to Word's answer to all of them is pinned
 * (`../lib/workers/pdf-text/left-to-right.pins.test.ts`), so a change made for
 * one kind of page cannot move another unseen (2026-12-27).
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import JSZip from "jszip";
import {
  docxDocumentOf,
  type DocxDocument,
} from "@/lib/workers/pdf-office-export/docx-layout";
import { docxPackage } from "@/lib/workers/pdf-office-export/docx-package";
import type {
  PdfPageScan,
  ScannedPage,
  ScannedTextLine,
} from "@/lib/workers/pdf-office-export/page-scan";
import { resolveNativePdfTextConfig } from "@/lib/workers/pdf-text/native-config";
import { createNativePdfTablesExtractor } from "@/lib/workers/pdf-text/native";
import type { FlowLine, FlowPage } from "@/lib/workers/pdf-text/parse";
import { parseBboxFlow } from "@/lib/workers/pdf-text/parse";
import type { FlowWithTables } from "@/lib/workers/pdf-text/ruled-flow";
import type { PageRules } from "@/lib/workers/pdf-text/ruled";
import { capturedPage } from "./captured-pages";

export interface FlowRecording {
  name: string;
  /** As `pdftotext -bbox-layout` prints it. */
  xhtml: string;
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** A module that keeps a reader's answer as a constant, not one that makes it. */
const KEEPS_XHTML = /export const \w+\s*=\s*['"`]<!DOCTYPE html/;

const escaped = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

/** A page as `pdftotext -bbox-layout` prints it. */
export function pageXhtml({ blocks }: Pick<FlowPage, "blocks">): string {
  let flow = -1;
  let out = "";
  for (const block of blocks) {
    if (block.flow !== flow) out += `${flow < 0 ? "" : "</flow>"}<flow>`;
    flow = block.flow;
    const lines = block.lines.map(
      ({ words }) =>
        `<line>${words
          .map(
            (w) =>
              `<word xMin="${w.xMin}" yMin="${w.yMin}" xMax="${w.xMax}" yMax="${w.yMax}">${escaped(w.text)}</word>`,
          )
          .join("")}</line>`,
    );
    out += `<block>${lines.join("")}</block>`;
  }
  return `<page width="612" height="792">${out}${flow < 0 ? "" : "</flow>"}</page>`;
}

/** Every value inside `value`, with the names that lead to it. */
function* inside(value: unknown, name: string): Generator<[string, unknown]> {
  yield [name, value];
  if (value && typeof value === "object")
    for (const [key, own] of Object.entries(value))
      yield* inside(own, `${name}.${key}`);
}

const isPacked = (value: unknown): value is { blocks: string[][] } => {
  const first = (value as { blocks?: unknown[][] } | null)?.blocks?.[0]?.[0];
  return typeof first === "string" && /^[\d.]+ [\d.]+\|/.test(first);
};

/** All of them, each once, by name. */
export async function flowRecordings(): Promise<FlowRecording[]> {
  const found = new Map<string, string>();
  const files = readdirSync(HERE, { recursive: true, encoding: "utf8" }).map(
    (f) => f.replaceAll("\\", "/"),
  );
  for (const file of files.sort()) {
    const full = path.join(HERE, file);
    const stem = file.replace(/\.\w+$/, "");
    if (file.endsWith(".json")) {
      const text = readFileSync(full, "utf8");
      if (!text.includes('"blocks"')) continue;
      for (const [name, value] of inside(JSON.parse(text), stem))
        if (isPacked(value)) {
          const xhtml = pageXhtml(capturedPage(value).pages[0]!);
          if (!found.has(xhtml)) found.set(xhtml, name);
        }
    } else if (/(?<!\.test)\.ts$/.test(file)) {
      if (!KEEPS_XHTML.test(readFileSync(full, "utf8"))) continue;
      const kept = (await import(
        /* @vite-ignore */ pathToFileURL(full).href
      )) as object;
      for (const [name, value] of inside({ ...kept }, stem))
        if (typeof value === "string" && value.includes("<word xMin"))
          if (!found.has(value)) found.set(value, name);
    }
  }
  return [...found].map(([xhtml, name]) => ({ name, xhtml }));
}

/** What PDF to Word's own reader makes of a recording: the whole chain. */
export function readRecording(xhtml: string): Promise<FlowWithTables> {
  return createNativePdfTablesExtractor(
    "pdftotext",
    resolveNativePdfTextConfig({}),
    { exec: () => Promise.resolve(xhtml) },
  )(new Uint8Array([1]));
}

/** One of poppler's lines as the page reader (pdf.js) would report it. */
function scannedLine(line: FlowLine): ScannedTextLine {
  const height = line.yMax - line.yMin;
  return {
    kind: "text",
    x: line.xMin,
    y: line.yMin,
    width: line.xMax - line.xMin,
    height,
    rotation: 0,
    flipH: false,
    flipV: false,
    baseline: 0.8 * height,
    runs: line.words.map((w, k) => ({
      text: `${k > 0 ? " " : ""}${w.text}`,
      family: "Arial",
      fontClass: "sans" as const,
      bold: false,
      italic: false,
      size: Math.round(height * 0.88 * 2) / 2,
      color: "000000",
      alpha: 1,
      invisible: false,
      spacing: 0,
      offset: w.xMin - line.xMin,
      extent: w.xMax - w.xMin,
    })),
  };
}

/** The page reader's answer for a recording, without its pictures. */
export function scanOf(
  xhtml: string,
  rules: ReadonlyMap<number, PageRules> = new Map(),
): PdfPageScan {
  const { pageCount, pages } = parseBboxFlow(xhtml);
  const sizes = [
    ...xhtml.matchAll(/<page width="([\d.]+)" height="([\d.]+)"/g),
  ].map((m) => [Number(m[1]), Number(m[2])] as const);
  return {
    pageCount,
    pages: pages.map(({ pageNumber, blocks }): ScannedPage => {
      const own = rules.get(pageNumber);
      return {
        pageNumber,
        width: sizes[pageNumber - 1]?.[0] ?? 612,
        height: sizes[pageNumber - 1]?.[1] ?? 792,
        items: blocks.flatMap((b) => b.lines.map(scannedLine)),
        picturesTooLarge: 0,
        picturesUndecoded: 0,
        picturesUnverified: false,
        flattened: false,
        ...(own ? { rules: own } : {}),
      } as ScannedPage;
    }),
  } as PdfPageScan;
}

/** The Word file's own text, `word/document.xml`. */
export async function documentXml(doc: DocxDocument): Promise<string> {
  const zip = await JSZip.loadAsync((await docxPackage(doc)).bytes);
  return zip.file("word/document.xml")!.async("string");
}

/** A recording as the Word file a visitor would get, and its reading. */
export async function recordedWord(
  xhtml: string,
  rules: ReadonlyMap<number, PageRules> = new Map(),
) {
  const read = await readRecording(xhtml);
  const { readTables, ...words } = read;
  const flow = rules.size > 0 ? await readTables!(rules) : words;
  const doc = docxDocumentOf(flow, scanOf(xhtml, rules));
  return { flow, doc, xml: await documentXml(doc) };
}
