import type { WorkerStatus } from "@/lib/workers/status";

/** How long between two questions, and how many: ten minutes in all. */
export const RECHECK_MS = 15_000;
export const RECHECKS = 40;
/**
 * Then once a minute, for fifty more. With steady jobs the proofs took eleven
 * minutes in the image (2026-12-23), and a page that gave up at ten kept its
 * note, and never got its last options.
 */
export const SLOW_RECHECK_MS = 60_000;
export const SLOW_RECHECKS = 50;

type Key = keyof WorkerStatus;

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

/**
 * Which of an answer's fields the page has read. What it draws is made from
 * those, so a field that is not here cannot move anything on it: Word to PDF
 * is not told about a new choice for slides.
 */
const reads = new WeakMap<WorkerStatus, Set<Key>>();
function watched(status: WorkerStatus): WorkerStatus {
  const read = new Set<Key>();
  const proxy = new Proxy(status, {
    get(target, key: Key) {
      read.add(key);
      return target[key];
    },
  });
  reads.set(proxy, read);
  return proxy;
}

/** A proof's answer, a flag or a list of languages: is there more in it? */
const more = (was: unknown, is: unknown) =>
  Array.isArray(is)
    ? is.length > (Array.isArray(was) ? was.length : 0)
    : is === true && was !== true;

/** OCR is not one flag: what it adds is the languages, once it is there. */
const answer = (status: WorkerStatus, key: Key): unknown =>
  key !== "ocr"
    ? status[key]
    : status.ocr.available
      ? status.ocr.languages
      : [];

/** What of the page's own fields `next` adds to `shown`, or takes away. */
function change(shown: WorkerStatus, next: WorkerStatus) {
  const read = [...(reads.get(shown) ?? [])].filter((k) => k !== "proving");
  return {
    gained: read.some((k) => more(answer(shown, k), answer(next, k))),
    lost: read.some((k) => more(answer(next, k), answer(shown, k))),
  };
}

/** The check that is asking now, if any: is it still the page's? */
let asking: (() => boolean) | null = null;

/**
 * Ask for the worker's status again, quietly, until it has settled. Its own
 * chunk, loaded only by a page whose first answer was unsettled.
 *
 * NOTHING MOVES UNDER A HAND. The options a proof opens are drawn above Run,
 * and the answer can come minutes after the page did: at 375 px Run went 205 px
 * down and a tick box came where it had been. So an answer that adds
 * something this page shows is held, and the note under Run offers it (a tool
 * that cannot run yet takes it at once: `WorkerPanelShell`). One that adds
 * nothing is taken. One that says less is a worker between two heartbeats, or
 * the next one: the page keeps what it has, and the job's own gate decides.
 */
export async function recheck(page: {
  sleep: (ms: number) => Promise<void>;
  /** Is this still the page's check? */
  live: () => boolean;
  /** What the page shows now. */
  shown: () => WorkerStatus | null;
  /** Show this. */
  take: (status: WorkerStatus) => void;
  /** Offer this: `take` it when the visitor asks. */
  hold: (status: WorkerStatus) => void;
}): Promise<void> {
  const first = page.shown();
  if (first) page.take(watched(first));
  if (asking?.()) return;
  asking = page.live;
  let held = false;
  try {
    for (let asked = 0; asked < RECHECKS + SLOW_RECHECKS; asked++) {
      await page.sleep(asked < RECHECKS ? RECHECK_MS : SLOW_RECHECK_MS);
      await seen();
      if (!page.live()) return;
      const status = await fetch("/api/worker/status", {
        headers: { accept: "application/json" },
      })
        .then((res) => (res.ok ? (res.json() as Promise<WorkerStatus>) : null))
        .catch(() => null);
      if (!page.live()) return;
      const shown = page.shown();
      if (!status || !shown) continue;
      if (
        status.pipeline.verdict === "configured" &&
        shown.pipeline.verdict !== "configured"
      )
        continue;
      const { gained, lost } = change(shown, status);
      if (gained) page.hold(watched(status));
      else if (!lost) page.take(watched(status));
      held = gained || (held && lost);
      if (!unsettled(status)) break;
    }
    // Nothing more is coming, so the note must not say that something is.
    const last = page.shown();
    if (last?.proving && !held) {
      const { proving: _, ...rest } = last;
      page.take(rest);
    }
  } finally {
    if (asking === page.live) asking = null;
  }
}
