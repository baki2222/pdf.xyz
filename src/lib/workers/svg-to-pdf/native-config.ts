/**
 * SVG to PDF's limits, as a LEAF (its only import is the leaf `./tools`), so
 * the tool page, the upload gate and the engine read the same numbers. The
 * browser, its time and its output cap are the HTML renderer's
 * (`../html-render/native-config`).
 */
export { SVG_TO_PDF_TOOL, SVG_TO_PDF_TOOLS } from "./tools";

const MIB = 1024 * 1024;

/**
 * The largest file the engine is handed. `PDFXYZ_SVG_MAX_INPUT_BYTES` can only
 * RAISE it: a lower override would make the page overstate what is accepted.
 */
export const SVG_DEFAULT_MAX_INPUT_BYTES = 20 * MIB;

/** The most the drawings of one job may hold together, unpacked. */
export const SVG_MAX_UNPACKED_BYTES = 50 * MIB;

/**
 * The most parts one drawing may have once every copy in it is counted: what
 * the browser would hold at the same time. Measured 2026-12-28 on Windows:
 * about 2 KB each, so 2 GB at this number and 12 to 20 seconds; the worker
 * host has 12 GB for everything.
 */
export const MAX_DRAWING_PARTS = 1_000_000;

/**
 * The most memory the browser may hold for one job, all its processes
 * together: for what the count above cannot see. The largest drawing the count
 * lets through held 1.7 GB on Windows. `PDFXYZ_SVG_MAX_MEMORY_BYTES` sets
 * another number.
 */
export const SVG_DEFAULT_MAX_MEMORY_BYTES = 4096 * MIB;

export interface NativeSvgToPdfConfig {
  maxInputBytes: number;
  maxMemoryBytes: number;
}

export function resolveNativeSvgToPdfConfig(
  env: Record<string, string | undefined> = process.env,
): NativeSvgToPdfConfig {
  const n = Number(env.PDFXYZ_SVG_MAX_INPUT_BYTES?.trim() || Number.NaN);
  const memory = Number(env.PDFXYZ_SVG_MAX_MEMORY_BYTES?.trim() || Number.NaN);
  return {
    maxMemoryBytes:
      Number.isSafeInteger(memory) && memory > 0
        ? memory
        : SVG_DEFAULT_MAX_MEMORY_BYTES,
    maxInputBytes:
      Number.isSafeInteger(n) && n > SVG_DEFAULT_MAX_INPUT_BYTES
        ? n
        : SVG_DEFAULT_MAX_INPUT_BYTES,
  };
}
