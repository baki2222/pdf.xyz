// @vitest-environment node
import { describe, expect, it } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import {
  MAX_SCAN_PAGES,
  SCAN_PAGES_WARN_AT,
  SCAN_SESSION_LIFETIME_MS,
  clearScanSession,
  readScanSession,
  syncScanSession,
} from "./scan-session-store";

/**
 * Scan to PDF's session safety (audit scan-to-pdf#4): the photos of a scan
 * in progress are kept in this browser's IndexedDB, so a reload or a crashed
 * tab can offer them back, and they are deleted once the PDF is downloaded
 * or the scan is cleared. A real (fake) IndexedDB is injected per test,
 * never installed as a global. Storage that fails — a private window, a full
 * disk — must not break the tool: every call resolves, and reads as empty.
 */

const photo = (name: string, text = name) =>
  new File([text], name, { type: "image/jpeg", lastModified: 1000 });

describe("the scan session store", () => {
  it("keeps the photos, their order and turns, and reads them back", async () => {
    const factory = new IDBFactory();
    const known = new Set<string>();
    const a = { id: "a", file: photo("a.jpg"), turns: 0 as const };
    const b = { id: "b", file: photo("b.jpg"), turns: 1 as const };
    expect(await syncScanSession([a, b], known, factory)).toBe(true);
    // Reordered, one turned, then one removed: each sync writes the state.
    expect(await syncScanSession([{ ...b, turns: 2 }, a], known, factory)).toBe(
      true,
    );
    const read = await readScanSession(factory);
    expect(read.map((p) => [p.id, p.turns, p.file.name])).toEqual([
      ["b", 2, "b.jpg"],
      ["a", 0, "a.jpg"],
    ]);
    expect(await read[0]!.file.text()).toBe("b.jpg");
    await syncScanSession([a], known, factory);
    expect((await readScanSession(factory)).map((p) => p.id)).toEqual(["a"]);
  });

  it("is empty after clearScanSession: nothing of the photos is left", async () => {
    const factory = new IDBFactory();
    await syncScanSession(
      [{ id: "a", file: photo("a.jpg"), turns: 0 }],
      new Set(),
      factory,
    );
    expect(await clearScanSession(factory)).toBe(true);
    expect(await readScanSession(factory)).toEqual([]);
  });

  it("does not break when the browser has no storage", async () => {
    const broken = {
      open() {
        throw new DOMException("blocked", "SecurityError");
      },
    } as unknown as globalThis.IDBFactory;
    const none = undefined;
    for (const factory of [broken, none]) {
      expect(
        await syncScanSession(
          [{ id: "a", file: photo("a.jpg"), turns: 0 }],
          new Set(),
          factory,
        ),
      ).toBe(false);
      expect(await readScanSession(factory)).toEqual([]);
      expect(await clearScanSession(factory)).toBe(false);
    }
  });

  /*
   * Review of lane w1 (2026-11-29): a kept scan never expired, and no time
   * was even stored, so photos of an ID left on a shared computer were
   * offered to the next person a month later. A session now lasts
   * SCAN_SESSION_LIFETIME_MS from its last change, checked on read, and an
   * expired one is deleted, not just hidden.
   */
  it("forgets a session older than its lifetime, and deletes it", async () => {
    const factory = new IDBFactory();
    const t0 = Date.UTC(2026, 10, 1);
    await syncScanSession(
      [{ id: "a", file: photo("passport.jpg"), turns: 0 }],
      new Set(),
      factory,
      t0,
    );
    // Inside the lifetime: offered.
    expect(
      await readScanSession(factory, t0 + SCAN_SESSION_LIFETIME_MS - 1),
    ).toHaveLength(1);
    // Past it: gone, and gone for good (an earlier clock no longer sees it).
    expect(
      await readScanSession(factory, t0 + SCAN_SESSION_LIFETIME_MS + 1),
    ).toEqual([]);
    expect(await readScanSession(factory, t0)).toEqual([]);
  });

  it("counts the lifetime from the last change, not the first photo", async () => {
    const factory = new IDBFactory();
    const known = new Set<string>();
    const t0 = Date.UTC(2026, 10, 1);
    const a = { id: "a", file: photo("a.jpg"), turns: 0 as const };
    await syncScanSession([a], known, factory, t0);
    const later = t0 + SCAN_SESSION_LIFETIME_MS / 2;
    await syncScanSession(
      [a, { id: "b", file: photo("b.jpg"), turns: 0 }],
      known,
      factory,
      later,
    );
    expect(
      await readScanSession(factory, t0 + SCAN_SESSION_LIFETIME_MS + 1),
    ).toHaveLength(2);
  });

  it("states a lifetime of one day", () => {
    expect(SCAN_SESSION_LIFETIME_MS).toBe(24 * 60 * 60 * 1000);
  });

  it("states a page ceiling, with a warning before it", () => {
    expect(MAX_SCAN_PAGES).toBe(100);
    expect(SCAN_PAGES_WARN_AT).toBeLessThan(MAX_SCAN_PAGES);
    expect(SCAN_PAGES_WARN_AT).toBeGreaterThan(MAX_SCAN_PAGES / 2);
  });
});
