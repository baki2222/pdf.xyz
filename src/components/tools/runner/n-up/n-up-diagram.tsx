"use client";

import { useEffect, useState } from "react";
import {
  N_UP_MARGINS,
  chooseSheetOrientation,
  nUpCells,
  nUpGrid,
  nUpSheetSize,
  orientedSheet,
  readDisplayedPageSizes,
  representativePageSize,
  type NUpOptions,
} from "@/lib/pdf/n-up";

type Size = { width: number; height: number };

/** The diagram's longer side on screen, in CSS pixels. */
const DIAGRAM_PX = 132;

/**
 * Where the pages land (audit n-up-pdf#6, 2026-12-06): one sheet, drawn in
 * the orientation the engine will use (Auto follows the most common page
 * shape, `representativePageSize`), its cells numbered in the order pages
 * fill them. Every number comes from the engine's own layout functions, so
 * the diagram and the file cannot disagree. Drawn with SVG attributes only:
 * no new stylesheet classes.
 */
export function NUpDiagram({
  bytes,
  options,
}: {
  bytes: Uint8Array;
  options: NUpOptions;
}) {
  const [sizes, setSizes] = useState<Size[] | null>(null);
  useEffect(() => {
    let live = true;
    readDisplayedPageSizes(bytes).then(
      (read) => {
        if (live && read.length > 0) setSizes(read);
      },
      // A file the reader cannot open has no diagram; Run says why.
      () => {},
    );
    return () => {
      live = false;
    };
  }, [bytes]);
  if (!sizes) return null;

  const orientation = chooseSheetOrientation(
    options,
    representativePageSize(sizes),
    sizes[0],
  );
  const landscape = orientation === "landscape";
  const sheet = orientedSheet(
    nUpSheetSize(options.sheet, sizes[0]!),
    landscape,
  );
  const grid = nUpGrid(options.perSheet, landscape);
  const margin = N_UP_MARGINS.find((m) => m.id === options.margin)?.points ?? 0;
  const cells = nUpCells(sheet, grid, options.order, margin, options.rtl);
  const scale = DIAGRAM_PX / Math.max(sheet.width, sheet.height);
  const font = Math.min(cells[0]!.width, cells[0]!.height) * 0.45;
  const stroke = Math.max(sheet.width, sheet.height) / 160;

  return (
    <svg
      role="img"
      aria-label={`Where the pages land: a ${orientation} sheet, ${grid.cols} across and ${grid.rows} down, numbered in the order the pages fill it.`}
      viewBox={`0 0 ${sheet.width} ${sheet.height}`}
      width={Math.round(sheet.width * scale)}
      height={Math.round(sheet.height * scale)}
    >
      <rect
        x={stroke / 2}
        y={stroke / 2}
        width={sheet.width - stroke}
        height={sheet.height - stroke}
        fill="none"
        stroke="currentColor"
        strokeWidth={stroke}
      />
      {cells.map((cell, i) => {
        // PDF space (origin bottom-left) to SVG space (origin top-left).
        const top = sheet.height - cell.y - cell.height;
        return (
          <g key={i}>
            <rect
              x={cell.x}
              y={top}
              width={cell.width}
              height={cell.height}
              fill="currentColor"
              fillOpacity={0.08}
              stroke="currentColor"
              strokeOpacity={0.5}
              strokeWidth={stroke / 2}
            />
            <text
              x={Math.round(cell.x + cell.width / 2)}
              y={Math.round(top + cell.height / 2)}
              fontSize={font}
              textAnchor="middle"
              dominantBaseline="central"
              fill="currentColor"
            >
              {i + 1}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
