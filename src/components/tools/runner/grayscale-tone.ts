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

/**
 * The result screen's note when Black and white turned pages mostly black
 * (more than half; `mostlyBlackPages` in `@/lib/pdf/grayscale-bitonal`):
 * a photo or a dark page, which pure black and white cannot show.
 */
export function mostlyBlackNote(pages: readonly number[]): string {
  const which =
    pages.length === 1
      ? `Page ${pages[0]} came`
      : pages.length <= 5
        ? `Pages ${pages.slice(0, -1).join(", ")} and ${pages.at(-1)} came`
        : `${pages.length} pages came`;
  return `${which} out mostly black. Black and white suits text on light paper; for a photo or a dark page, choose Shades of gray and convert again.`;
}
