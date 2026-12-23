import { useEffect, useState } from "react";
import { getPageRotations } from "@/lib/pdf/engine";
import { errorMessage } from "../runner-kit";
import { explainLocked, openForBatch } from "./open-for-batch";

/** A file's page count, or why it cannot be numbered, in the row's words. */
export type PageCount = { pages: number } | { refused: string };

/** Counts already read, so a new order or a switched style reads nothing. */
const known = new WeakMap<File, PageCount>();

async function countOf(file: File): Promise<PageCount> {
  try {
    const { bytes } = await openForBatch(file);
    const rotations = await explainLocked(bytes, () => getPageRotations(bytes));
    return { pages: rotations.length };
  } catch (error) {
    return { refused: errorMessage(error) };
  }
}

/**
 * How many pages each file has, read before the run and one file at a time,
 * through the same open and the same refusals as the run itself
 * (`openForBatch`, `explainLocked`). A file missing from the map is still
 * being counted. Off until `on`: a run that restarts in each file needs no
 * count.
 */
export function usePageCounts(
  files: readonly File[],
  on: boolean,
): ReadonlyMap<File, PageCount> {
  const [counts, setCounts] = useState<ReadonlyMap<File, PageCount>>(
    () => new Map(),
  );
  useEffect(() => {
    if (!on) return;
    let alive = true;
    void (async () => {
      for (const file of files) {
        const count = known.get(file) ?? (await countOf(file));
        known.set(file, count);
        if (!alive) return;
        setCounts((prev) =>
          prev.has(file) ? prev : new Map(prev).set(file, count),
        );
      }
    })();
    return () => {
      alive = false;
    };
  }, [files, on]);
  return counts;
}
