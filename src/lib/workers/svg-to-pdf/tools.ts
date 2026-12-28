/**
 * The tool the SVG engine owns, as a LEAF module: no imports, for the same
 * reason as `../epub/tools.ts` (the web tier reads it with the ceiling).
 */
export const SVG_TO_PDF_TOOL = "svg-to-pdf";
export const SVG_TO_PDF_TOOLS = [SVG_TO_PDF_TOOL] as const;
