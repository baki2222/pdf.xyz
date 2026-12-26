import { countPdfPages } from "@/lib/pdf/page-count";
import { PageRangeError, parsePageList } from "@/lib/pdf/ranges";

/** A larger file is counted by our server alone, not in the visitor's tab. */
const MOST_BYTES = 40 * 1024 * 1024;

/**
 * What is wrong with the typed pages, asked before anything uploads. Null when
 * they are pages of this PDF, and when the browser cannot tell: a locked or a
 * damaged file. Our server asks the same question of every file.
 */
export async function typedPagesProblem(
  bytes: Uint8Array,
  typed: string,
): Promise<string | null> {
  const count = await countPdfPages(bytes, MOST_BYTES);
  if (!count) return null;
  try {
    parsePageList(typed, count);
    return null;
  } catch (error) {
    if (error instanceof PageRangeError) return error.message;
    throw error;
  }
}
