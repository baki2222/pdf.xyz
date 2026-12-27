/**
 * The memory a browser and the processes it started hold, read from /proc, and
 * the stop when it passes a limit.
 *
 * WHY (2026-12-28, with SVG to PDF): a time limit does not bound memory, and
 * counting what is in a file (`../svg-to-pdf/page-script`) gives a better
 * answer but only knows what it counts. This asks for the property itself,
 * whatever the file did.
 */
import { readdirSync, readFileSync } from "node:fs";

/** Thrown by a render whose browser held more than it may. */
export class RenderMemoryError extends Error {
  constructor(readonly maxBytes: number) {
    super("chromium-memory-limit");
    this.name = "RenderMemoryError";
  }
}

/**
 * What `pid` and every process under it hold, in bytes; null where it cannot
 * be read (no /proc, or the browser is gone). Its own memory, in use or
 * swapped out; not the program's files, which they all share.
 */
export function treeMemory(pid: number, proc = "/proc"): number | null {
  let ids: string[];
  try {
    ids = readdirSync(proc).filter((id) => /^\d+$/.test(id));
  } catch {
    return null;
  }
  const held = new Map<number, number>();
  const under = new Map<number, number[]>();
  for (const id of ids) {
    let status: string;
    try {
      status = readFileSync(`${proc}/${id}/status`, "latin1");
    } catch {
      continue; // It ended while we looked.
    }
    const field = (name: string) =>
      Number(new RegExp(`^${name}:\\s*(\\d+)`, "m").exec(status)?.[1] ?? 0);
    held.set(
      Number(id),
      (field("RssAnon") + field("RssShmem") + field("VmSwap")) * 1024,
    );
    const parent = field("PPid");
    under.set(parent, [...(under.get(parent) ?? []), Number(id)]);
  }
  if (!held.has(pid)) return null;
  let sum = 0;
  const open = [pid];
  for (let at = open.pop(); at !== undefined; at = open.pop()) {
    sum += held.get(at) ?? 0;
    open.push(...(under.get(at) ?? []));
  }
  return sum;
}

/** Between two looks: a page fills about 100 MB in this time (measured). */
const LOOK_EVERY_MS = 100;

export interface MemoryWatch {
  /** Rejects with {@link RenderMemoryError}; never resolves. */
  exceeded: Promise<never>;
  stop: () => void;
}

export function watchMemory(
  pid: number,
  maxBytes: number,
  read: (pid: number) => number | null = treeMemory,
): MemoryWatch {
  let timer: ReturnType<typeof setInterval> | undefined;
  const exceeded = new Promise<never>((_, reject) => {
    timer = setInterval(() => {
      if ((read(pid) ?? 0) <= maxBytes) return;
      clearInterval(timer);
      reject(new RenderMemoryError(maxBytes));
    }, LOOK_EVERY_MS);
  });
  exceeded.catch(() => {});
  return { exceeded, stop: () => clearInterval(timer) };
}
