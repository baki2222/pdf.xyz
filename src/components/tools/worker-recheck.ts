import type { WorkerStatus } from "@/lib/workers/status";

/** How long between two questions, and how many: ten minutes in all. */
export const RECHECK_MS = 15_000;
export const RECHECKS = 40;

/**
 * Has this answer more to say soon? A worker that has just started is still
 * proving what it offers; one that is set up and was not heard may be between
 * two deploys. (`use-worker-status.ts` asks this before it loads this file.)
 */
const unsettled = (status: WorkerStatus) =>
  status.proving || status.pipeline.verdict === "configured";

/** Until the tab is looked at: a page nobody sees asks nothing. */
async function seen(): Promise<void> {
  while (globalThis.document?.hidden)
    await new Promise((resolve) =>
      document.addEventListener("visibilitychange", resolve, { once: true }),
    );
}

let asking = false;

/**
 * Ask for the worker's status again, quietly, until it has settled: the
 * controls a proof opens appear on the page that is already open, and nothing
 * on it goes back to "Checking…" meanwhile. Its own chunk, loaded only by a
 * page whose first answer was unsettled.
 */
export async function recheck(page: {
  sleep: (ms: number) => Promise<void>;
  /** Is this still the page's check? */
  live: () => boolean;
  take: (status: WorkerStatus) => void;
}): Promise<void> {
  if (asking) return;
  asking = true;
  try {
    for (let asked = 0; asked < RECHECKS; asked++) {
      await page.sleep(RECHECK_MS);
      await seen();
      if (!page.live()) return;
      const status = await fetch("/api/worker/status", {
        headers: { accept: "application/json" },
      })
        .then((res) => (res.ok ? (res.json() as Promise<WorkerStatus>) : null))
        .catch(() => null);
      if (!page.live()) return;
      if (!status) continue;
      page.take(status);
      if (!unsettled(status)) return;
    }
  } finally {
    asking = false;
  }
}
