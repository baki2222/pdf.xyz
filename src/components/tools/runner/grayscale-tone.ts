import type { GrayTone } from "@/lib/pdf/grayscale-builder";

/**
 * Grayscale PDF's two kinds of page (audit grayscale-pdf#3), in the words the
 * runner shows and the content page repeats: one table, so the control, the
 * result screen and the copy cannot name them differently.
 */
export const GRAY_TONES: readonly {
  id: GrayTone;
  label: string;
  note: string;
}[] = [
  {
    id: "gray",
    label: "Shades of gray",
    note: "Keeps photos and shading as shades of gray.",
  },
  {
    id: "bw",
    label: "Black and white",
    note: "Every pixel becomes pure black or pure white: crisper printed text and a smaller file, but photos and shading turn to solid black and white.",
  },
];

export function grayToneLabel(tone: GrayTone): string {
  return GRAY_TONES.find((option) => option.id === tone)!.label;
}

/** The result screen's title and download button for each tone. */
export function grayToneResult(tone: GrayTone): {
  title: string;
  download: string;
} {
  return tone === "bw"
    ? {
        title: "Black-and-white PDF ready",
        download: "Download black-and-white PDF",
      }
    : { title: "Grayscale PDF ready", download: "Download grayscale PDF" };
}
