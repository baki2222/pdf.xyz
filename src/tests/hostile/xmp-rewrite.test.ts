import { describe, expect, test } from "vitest";
import { runBounded } from "./bounded";

// Review finding 8 of audit remove-pages#5 (2026-12-06): Delete, Extract,
// Split and Organize carry the XMP packet and rewrite its title with the
// file's own. The rewrite was a lazy regex across the whole packet, so a
// packet of unclosed "<dc:title>" tags (deflate makes 4 MiB of it a tiny
// file) froze the page for minutes: 400 KB took 2.1 s, quadratic. The
// rewrite now finds each tag and its close once (`spliceBetween` in
// attachment-carry.ts). Each case runs in a child the parent can kill, so
// a regression is a red "hang", not a stalled CI job; the witness is the
// settled value — the output still has its page and a packet.
const CHILD = "src/tests/hostile/xmp-rewrite.child.ts";

const KILL_MS = 30_000;

describe("the XMP rewrite is linear in the packet (hostile)", () => {
  for (const entry of [
    "unclosed-title",
    "unclosed-li",
    "many-bindings",
  ] as const) {
    test(`Delete Pages settles on a 4 MiB packet of ${entry}`, async () => {
      const r = await runBounded(CHILD, [entry], KILL_MS);
      expect(r).toMatchObject({
        kind: "settled",
        value: { ok: true, pages: 1 },
      });
      // The packet is carried, not dropped to dodge the work.
      const value = (r as { value: { xmpBytes: number } }).value;
      expect(value.xmpBytes).toBeGreaterThan(4_000_000);
    }, 40_000);
  }
});
