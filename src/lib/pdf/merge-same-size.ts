import { PdfEngineError } from "./engine-errors";
import { RESIZE_SIZES, resizePdf, type ResizeSizeId } from "./resize";

/**
 * Merge PDF's opt-in "Make every page the same size" (audit merge-pdf#7,
 * 2026-12-06): after the merge, every page becomes one of Resize PDF's named
 * sizes, its content scaled to fit and centred. It is Resize PDF's own "Scale
 * content to fit", run on the merged file, so links, comments and the places
 * bookmarks open move with the content (`resize.ts`).
 *
 * Every page is made the PORTRAIT size chosen, whatever its own shape: the
 * point of the option is one size for the whole file, so a landscape page is
 * scaled down onto the portrait sheet rather than turned.
 *
 * A module of its own, loaded by the merge runner only when the box is
 * ticked, so neither the page nor a plain merge pays for the resizer.
 */

export type MergePageSizeId = Exclude<ResizeSizeId, "custom">;

/** The sizes offered: Resize PDF's named table, in its order. */
export const MERGE_PAGE_SIZES: readonly {
  id: MergePageSizeId;
  label: string;
}[] = RESIZE_SIZES.map(({ id, label }) => ({ id, label }));

/** Every page of `bytes` made the `id` size, portrait, content fitted. */
export async function makePagesSameSize(
  bytes: Uint8Array,
  id: MergePageSizeId,
): Promise<Uint8Array> {
  const target = RESIZE_SIZES.find((s) => s.id === id);
  if (!target) {
    throw new PdfEngineError("Choose one of the page sizes offered.");
  }
  const { bytes: out } = await resizePdf(bytes, {
    width: target.size.width,
    height: target.size.height,
    orientation: "portrait",
    mode: "fit",
  });
  return out;
}
