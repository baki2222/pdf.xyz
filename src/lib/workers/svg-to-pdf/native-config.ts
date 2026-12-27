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

export interface NativeSvgToPdfConfig {
  maxInputBytes: number;
}

export function resolveNativeSvgToPdfConfig(
  env: Record<string, string | undefined> = process.env,
): NativeSvgToPdfConfig {
  const n = Number(env.PDFXYZ_SVG_MAX_INPUT_BYTES?.trim() || Number.NaN);
  return {
    maxInputBytes:
      Number.isSafeInteger(n) && n > SVG_DEFAULT_MAX_INPUT_BYTES
        ? n
        : SVG_DEFAULT_MAX_INPUT_BYTES,
  };
}
