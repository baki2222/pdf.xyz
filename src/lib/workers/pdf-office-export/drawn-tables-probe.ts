/**
 * Does THIS worker image make a Word table of a table the page DRAWS, and of
 * nothing else (2026-12-27, heartbeat key `docxDrawnTables`)? One generated
 * page for the start-up proof (`provesDocxDrawnTables`):
 *
 *   - a grid of three rows and three columns with one merged heading, white
 *     words on dark blue. Its level lines are strokes and its upright ones
 *     thin filled rectangles, the two ways programs draw them;
 *   - under it, two columns of prose with a short heading each, and three
 *     level rules over and under them, which must stay prose. With upright
 *     lines beside them the same rules would be a table, so it is the
 *     direction of the lines that the proof asks about.
 *
 * An image before this key reads no line of the page: the words of the grid
 * are too few rows for a table of words, and the file has none.
 */
import { PDFDocument, rgb } from "pdf-lib";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";
import {
  asXmlCarries,
  docxLayoutProblems,
  docxPageTexts,
  docxStructureProblems,
  readDocxStructure,
  type DocxBodyBlock,
} from "./docx-structure";

type Table = Extract<DocxBodyBlock, { kind: "tbl" }>;

export const DOCX_DRAWN_TABLES_PROBE = {
  heading: "Winter ferries",
  rows: [
    ["North pier", "Meghna Queen", "Open"],
    ["South pier", "Harbour Star", "Closed"],
  ],
  prose: [
    [
      "The ferry",
      "The ferry leaves the harbour every morning at seven",
      "and comes back at noon, when the tide is at its lowest",
      "and the boats can be washed on the stones of the pier.",
    ],
    [
      "The road",
      "Nobody on the island owns a car, and the narrow road",
      "from the pier to the village is walked by all who live",
      "there, with a cart for whatever is too heavy to carry.",
    ],
  ],
} as const;

const HEIGHT = 792;
const LEFT = 54;
const RIGHT = 558;
/** The grid, points from the left and from the top; every line 1 point. */
const COLUMN = 168;
const ROW = 26;
const TOP = 90;
/** Dark blue behind the heading, and the lines' own blue. */
const FILL = "003366";
const LINE = "336699";
/** The rules over and under the prose, points from the top. */
const RULES = [230, 254, 312] as const;

const colour = (hex: string) =>
  rgb(
    ...([0, 2, 4].map((k) => parseInt(hex.slice(k, k + 2), 16) / 255) as [
      number,
      number,
      number,
    ]),
  );

export async function docxDrawnTablesProbePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p = DOCX_DRAWN_TABLES_PROBE;
  const font = await embedDrawingFont(
    doc,
    [p.heading, ...p.rows.flat(), ...p.prose.flat()],
    "sans",
  );
  const page = doc.addPage([612, HEIGHT]);
  const write = (
    text: string,
    x: number,
    y: number,
    size: number,
    ink = "000000",
  ) =>
    page.drawText(text, { x, y: HEIGHT - y, size, font, color: colour(ink) });
  const level = (y: number) =>
    page.drawLine({
      start: { x: LEFT, y: HEIGHT - y },
      end: { x: RIGHT, y: HEIGHT - y },
      thickness: 1,
      color: colour(LINE),
    });
  const bottom = TOP + 3 * ROW;
  page.drawRectangle({
    x: LEFT,
    y: HEIGHT - TOP - ROW,
    width: RIGHT - LEFT,
    height: ROW,
    color: colour(FILL),
  });
  for (const k of [0, 1, 2, 3]) {
    level(TOP + k * ROW);
    // The heading goes over all three columns: no line inside it.
    const top = k === 0 || k === 3 ? TOP : TOP + ROW;
    page.drawRectangle({
      x: LEFT + k * COLUMN - 0.5,
      y: HEIGHT - bottom,
      width: 1,
      height: bottom - top,
      color: colour(LINE),
    });
  }
  write(p.heading, LEFT + 8, TOP + 17, 11, "FFFFFF");
  p.rows.forEach((row, r) =>
    row.forEach((text, c) =>
      write(text, LEFT + 8 + c * COLUMN, TOP + 17 + (r + 1) * ROW, 11),
    ),
  );
  for (const y of RULES) level(y);
  p.prose.forEach(([head, ...lines], c) => {
    const x = LEFT + c * 264;
    write(head, x, 246, 11);
    lines.forEach((text, i) => write(text, x, 270 + i * 14, 9));
  });
  return doc.save();
}

const words = (text: string) => text.split(/\s+/).filter(Boolean).sort();
const textOf = (blocks: readonly DocxBodyBlock[]) =>
  blocks
    .map((b) => (b.kind === "p" ? b.runs.map((r) => r.text).join("") : "TABLE"))
    .join("\n");

/**
 * Why `docx` is NOT the probe's page, or null when it is; one reason each, so
 * that each negative control fails on its own check:
 *   1. "structure" (Word could refuse it) and "layout" (`docxLayoutProblems`);
 *   2. "prose": words of the two columns stand in a table;
 *   3. "no table": the grid is not one table;
 *   4. "cells": its rows, its merged heading or its words are others;
 *   5. "widths" and "lines": they are not the page's;
 *   6. "shade": the heading is not white on its dark blue, or another cell
 *      has a colour;
 *   7. "text": the page's words are not all there, each once.
 */
export async function docxDrawnTablesProblem(
  docx: Uint8Array,
): Promise<string | null> {
  if ((await docxStructureProblems(docx)).length > 0) return "structure";
  const body = await readDocxStructure(docx);
  if (docxLayoutProblems(body).length > 0) return "layout";
  const p = DOCX_DRAWN_TABLES_PROBE;
  const tables = body.blocks.filter((b): b is Table => b.kind === "tbl");
  const inTables = tables
    .flatMap((t) => t.rows.flatMap((r) => r.cells.map((c) => textOf(c.blocks))))
    .join("\n");
  if (p.prose.flat().some((line) => inTables.includes(asXmlCarries(line))))
    return "prose";
  const [table] = tables;
  if (!table || tables.length > 1) return "no table";
  const read = table.rows.map((r) =>
    r.cells.map((c) => [c.span, textOf(c.blocks)]),
  );
  const want = [
    [[3, asXmlCarries(p.heading)]],
    ...p.rows.map((row) => row.map((text) => [1, asXmlCarries(text)])),
  ];
  if (JSON.stringify(read) !== JSON.stringify(want)) return "cells";
  if (
    table.gridCols.length !== 3 ||
    table.gridCols.some((w) => Math.abs(w / 20 - COLUMN) > 3)
  )
    return "widths";
  const cells = table.rows.flatMap((r) => r.cells);
  const sides = ["top", "left", "bottom", "right", "insideH", "insideV"].map(
    (side) => table.borders?.[side],
  );
  if (
    cells.some((c) => c.borders) ||
    sides.some((s) => s?.val !== "single" || s.color !== LINE || s.sz !== 8)
  )
    return "lines";
  const [heading, ...others] = cells;
  const inks = heading!.blocks.flatMap((b) =>
    b.kind === "p" ? b.runs.map((r) => r.color) : [],
  );
  if (
    heading!.fill !== FILL ||
    inks.some((ink) => ink !== "FFFFFF") ||
    others.some((c) => c.fill !== undefined)
  )
    return "shade";
  const all = [p.heading, ...p.rows.flat(), ...p.prose.flat()].join(" ");
  const got = words(docxPageTexts(body).join("\n"));
  return got.join(" ") === words(asXmlCarries(all)).join(" ") ? null : "text";
}
