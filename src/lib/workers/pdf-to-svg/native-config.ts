/**
 * PDF to SVG's settings, from the environment: a kill switch, the `mutool` to
 * run, the largest upload, and the Ghostscript that PDF to PDF/A names too. Node-free, so it is tested directly.
 *
 * The limits of one page and of one job are not settings: the tool's page
 * states them (`./limits`).
 */
const OFF = new Set(["0", "false", "no", "off", "disabled"]);

export const PDF_TO_SVG_ENV = {
  enable: "PDFXYZ_PDF_TO_SVG",
  bin: "PDFXYZ_PDF_TO_SVG_MUTOOL_BIN",
  maxInputBytes: "PDFXYZ_PDF_TO_SVG_MAX_INPUT_BYTES",
  ghostscriptBin: "PDFXYZ_GHOSTSCRIPT_BIN",
} as const;

export interface PdfToSvgConfig {
  enabled: boolean;
  /** A name looked up on the PATH, or an absolute path. */
  binary: string;
  overridden: boolean;
  ghostscript: string;
  maxInputBytes: number;
}

export function resolvePdfToSvgConfig(
  env: Record<string, string | undefined> = process.env,
): PdfToSvgConfig {
  const bin = env[PDF_TO_SVG_ENV.bin]?.trim() ?? "";
  const most = Number(env[PDF_TO_SVG_ENV.maxInputBytes]?.trim() || Number.NaN);
  return {
    enabled: !OFF.has(env[PDF_TO_SVG_ENV.enable]?.trim().toLowerCase() ?? ""),
    binary: bin || "mutool",
    overridden: bin.startsWith("/"),
    ghostscript: env[PDF_TO_SVG_ENV.ghostscriptBin]?.trim() || "gs",
    maxInputBytes:
      Number.isSafeInteger(most) && most > 0 ? most : 100 * 1024 * 1024,
  };
}
