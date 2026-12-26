// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { signedAgain, signedPdf } from "@/tests/signature-value-pdf";
import { giveTurn, Pace } from "./pace";
import { scanPdfStreams } from "./pdfjs-guard";
import { checkSignatures } from "./signature-check/check";

/**
 * A browser wakes the timers of a tab that is not in front about once a
 * second. The scan of an ordinary 15 MB PDF waited for one after every two
 * megabytes of work, so it took half a second in front and 16 behind.
 */
describe("a turn for the page", () => {
  afterEach(() => vi.unstubAllGlobals());
  /** What waits for a timer now waits for good. */
  const noTimers = () => vi.stubGlobal("setTimeout", () => 0);

  it("lets what was waiting run first", async () => {
    let ran = false;
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      ran = true;
      port1.close();
    };
    port2.postMessage(0);
    // One that is no turn at all: what is chained to it runs before the rest.
    for (let i = 0; i < 100; i += 1) await Promise.resolve();
    expect(ran).toBe(false);
    await giveTurn();
    expect(ran).toBe(true);
  });

  it("comes when enough was done, and counts from there", async () => {
    const pace = new Pace(10);
    expect([pace.due(6), pace.due(6)]).toEqual([false, true]);
    let ran = false;
    setImmediate(() => (ran = true));
    await pace.rest();
    await pace.rest();
    expect(ran).toBe(true);
    expect(pace.due(6)).toBe(false);
  });

  it("is no timer in the scan of a large file", async () => {
    noTimers();
    const rests = vi.spyOn(Pace.prototype, "rest");
    const page = "0 0 m 9 9 l S\n".repeat(750_000);
    const text = `%PDF-1.7\n1 0 obj\n<< /Length ${page.length} >>\nstream\n${page}\nendstream\nendobj\n`;
    await scanPdfStreams(new Uint8Array(Buffer.from(text, "latin1")));
    expect(rests.mock.calls.length).toBeGreaterThan(1);
    rests.mockRestore();
  });

  it("is no timer in the check of a large file with two signatures", async () => {
    noTimers();
    const before = `% ${"0".repeat(9 * 2 ** 20)}\n`;
    const result = await checkSignatures(
      signedAgain(signedPdf({}, { before }), 20),
    );
    expect(result.kind).toBe("checked");
  });
});
