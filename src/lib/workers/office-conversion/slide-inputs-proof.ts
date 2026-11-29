/**
 * The pieces the in-image proof (`pnpm worker:office-input-proof`) uses to
 * show that THIS image's LibreOffice converts PowerPoint Show and template
 * files like a deck (audit wave 2 powerpoint-to-pdf#2), kept here so they
 * are unit-tested where no LibreOffice runs.
 *
 * A .ppsx or .potx is a .pptx whose main part says it is a show or a
 * template in `[Content_Types].xml`, and nothing else differs; PowerPoint
 * saves them that way. {@link retagPptx} writes one from a real .pptx (the
 * image's own LibreOffice makes that from `slideDeckOdp`). A .pps or .pot is
 * a .ppt's bytes under another name, as PowerPoint 97–2003 saved them.
 */
import JSZip from "jszip";

const MAIN = "application/vnd.openxmlformats-officedocument.presentationml";

/** The main part's content type for each kind. */
export const PPTX_MAIN_TYPES = {
  presentation: `${MAIN}.presentation.main+xml`,
  slideshow: `${MAIN}.slideshow.main+xml`,
  template: `${MAIN}.template.main+xml`,
} as const;

/**
 * The .pptx as a Show (`slideshow`) or template (`template`): its main
 * part's content type swapped, every other byte of every part kept. Throws
 * when the package does not declare a presentation main part, so a proof
 * never converts a file that is not what it is named.
 */
export async function retagPptx(
  pptx: Uint8Array,
  kind: "slideshow" | "template",
): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(pptx);
  const types = await zip.file("[Content_Types].xml")?.async("string");
  if (!types || !types.includes(PPTX_MAIN_TYPES.presentation))
    throw new Error("not a .pptx: no presentation main part");
  zip.file(
    "[Content_Types].xml",
    types.split(PPTX_MAIN_TYPES.presentation).join(PPTX_MAIN_TYPES[kind]),
  );
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

/**
 * Did a PDF print exactly `expected` pages, holding every word in `words`
 * and none of `absent`? The detail names what failed, never document text
 * beyond the fixture's own proof words.
 */
export function slidePdfVerdict(
  pages: readonly string[],
  expected: {
    pages: number;
    words: readonly string[];
    absent?: readonly string[];
  },
): { ok: boolean; detail: string } {
  const text = pages.join("\n");
  const missing = expected.words.filter((w) => !text.includes(w));
  const present = (expected.absent ?? []).filter((w) => text.includes(w));
  const ok =
    pages.length === expected.pages &&
    missing.length === 0 &&
    present.length === 0;
  return {
    ok,
    detail: `${pages.length} page(s) (want ${expected.pages})${missing.length ? `; missing ${JSON.stringify(missing)}` : ""}${present.length ? `; should not print ${JSON.stringify(present)}` : ""}`,
  };
}
