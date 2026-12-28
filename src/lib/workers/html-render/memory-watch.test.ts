// @vitest-environment node
/**
 * The limit on a browser's memory, on a /proc written here: the numbers are
 * Linux's own format. What a render makes of it is in `memory-limit.test.ts`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { RenderMemoryError, treeMemory, watchMemory } from "./memory-watch";

const proc = mkdtempSync(path.join(tmpdir(), "pdfxyz-proc-"));
afterAll(() => rmSync(proc, { recursive: true, force: true }));
const process_ = (pid: number, parent: number, rss?: number, swap = 0) => {
  mkdirSync(path.join(proc, String(pid)));
  writeFileSync(
    path.join(proc, String(pid), "status"),
    `Name:\tchrome\nState:\tR (running)\nTgid:\t${pid}\nPid:\t${pid}\nPPid:\t${parent}\nVmPeak:\t 99999999 kB\nVmSize:\t 99999999 kB\nVmHWM:\t 88888888 kB\n${rss === undefined ? "" : `VmRSS:\t  ${rss + 77777} kB\nRssAnon:\t  ${rss - 4} kB\nRssFile:\t  77777 kB\nRssShmem:\t  4 kB\nVmSwap:\t       ${swap} kB\n`}Threads:\t9\n`,
  );
};
process_(1, 0, 5000);
process_(20, 1, 100);
// The browser's helper, and the page under that: Chromium's own shape.
process_(21, 20, 10);
process_(22, 21, 700, 50);
// Ended and not yet collected: it holds nothing.
process_(23, 21);
// Another browser's page.
process_(31, 30, 9000);
// Read while one ended and its number was given to the other's child: each is
// said to be under the other.
process_(41, 42, 5);
process_(42, 41, 6);
mkdirSync(path.join(proc, "sys"));
mkdirSync(path.join(proc, "24"));

describe("what a browser holds", () => {
  it("is itself and all under it, in memory and swapped out, and nobody else", () => {
    expect(treeMemory(20, proc)).toBe((100 + 10 + 700 + 50) * 1024);
    expect(treeMemory(22, proc)).toBe(750 * 1024);
  });

  it("counts each process once, however the numbers point", () => {
    expect(treeMemory(41, proc)).toBe((5 + 6) * 1024);
  });

  it("is not known for one that is gone, or without /proc", () => {
    expect(treeMemory(99, proc)).toBeNull();
    expect(treeMemory(20, path.join(proc, "nowhere"))).toBeNull();
  });
});

describe("the watch", () => {
  it("takes a look that failed for no answer, and looks again", async () => {
    vi.useFakeTimers();
    try {
      const read = vi
        .fn(() => 11)
        .mockImplementationOnce(() => {
          throw new Error("EMFILE");
        });
      const said = vi.fn();
      watchMemory(7, 10, read).exceeded.catch(said);
      await vi.advanceTimersToNextTimerAsync();
      expect(said).not.toHaveBeenCalled();
      await vi.advanceTimersToNextTimerAsync();
      expect(said).toHaveBeenCalledWith(new RenderMemoryError(10));
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects once it is over the limit, not at it, and not when it is unknown", async () => {
    vi.useFakeTimers();
    try {
      const played = [null, 10, 11, 12];
      const read = vi.fn(() => played.shift() ?? null);
      const watch = watchMemory(7, 10, read);
      const said = vi.fn();
      watch.exceeded.catch(said);
      await vi.advanceTimersToNextTimerAsync();
      await vi.advanceTimersToNextTimerAsync();
      expect(said).not.toHaveBeenCalled();
      await vi.advanceTimersToNextTimerAsync();
      expect(said).toHaveBeenCalledWith(new RenderMemoryError(10));
      expect(read).toHaveBeenLastCalledWith(7);
      // It looks no more after that, nor after `stop`.
      expect(vi.getTimerCount()).toBe(0);
      watchMemory(7, 10, read).stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
