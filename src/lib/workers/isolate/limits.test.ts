import { describe, expect, it } from "vitest";
import { DEFAULT_LEASE_SECONDS } from "../queue/redis-config";
import {
  HELPER_WALL_MS,
  ISOLATED_HEAP_MB,
  ISOLATED_RSS_MB,
  ISOLATED_START_MS,
  ISOLATED_WALL_MS,
  SPARE_CHILDREN,
  SPARE_CHILDREN_FROM_SOURCE,
} from "./limits";

describe("the isolated read's limits", () => {
  it("start plus wall ends inside the queue's lease ceiling, with room", () => {
    const lease = DEFAULT_LEASE_SECONDS * 1000;
    expect(lease).toBeGreaterThan(60_000);
    // Room for the kill, the folder and the job's own record.
    expect(ISOLATED_START_MS + ISOLATED_WALL_MS).toBeLessThanOrEqual(
      lease - 30_000,
    );
  });

  it("a helper's read is shorter than a job's", () => {
    const helpers = Object.values(HELPER_WALL_MS);
    expect(helpers.length).toBeGreaterThan(0);
    expect(helpers.filter((limit) => limit >= ISOLATED_WALL_MS)).toEqual([]);
  });

  it("one job with OCR first finds a loaded child for each of its reads", () => {
    // The Redo pre-pass, the page count, and then the tool's own, which may
    // be of either kind.
    expect(SPARE_CHILDREN["pdf-lib"]).toBeGreaterThanOrEqual(3);
    expect(SPARE_CHILDREN.pdfjs).toBeGreaterThanOrEqual(1);
  });

  it("half as many wait when each is started from the sources", () => {
    for (const kind of ["pdf-lib", "pdfjs"] as const)
      expect(SPARE_CHILDREN_FROM_SOURCE[kind]).toBe(SPARE_CHILDREN[kind] / 2);
  });

  it("the resident limit is above the heap's, or no file could reach the heap's", () => {
    expect(ISOLATED_RSS_MB).toBeGreaterThan(ISOLATED_HEAP_MB);
  });
});
