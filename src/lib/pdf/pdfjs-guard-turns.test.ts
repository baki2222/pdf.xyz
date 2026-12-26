import { afterEach, describe, expect, it, vi } from "vitest";

import { Pace } from "./pace";
import { scanPdfStreams } from "./pdfjs-guard";

/**
 * The scan runs on the page's own thread before a document opens. A 20 MB
 * Excel export held it for 1.4 to 2.5 seconds, and a small file with 60,000
 * packed streams for longer, because nothing in the scan let the page answer
 * a click: a stream the browser unpacks hands over its chunks without a turn
 * in between.
 */
describe("a page stays usable while a file is scanned", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** How often everything else on the thread gets its turn: see pace.test. */
  async function turns(bytes: Uint8Array): Promise<number> {
    const waits = vi.spyOn(Pace.prototype, "rest");
    const scan = await scanPdfStreams(bytes);
    const count = waits.mock.calls.length;
    waits.mockRestore();
    expect(scan.exceeded).toBeNull();
    return count;
  }
  const file = (objects: string[]) =>
    new Uint8Array(
      Buffer.from(
        `%PDF-1.7\n${objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join("")}`,
        "latin1",
      ),
    );
  const stream = (data: string, filter = "") =>
    `<< /Length ${data.length} ${filter} >>\nstream\n${data}\nendstream`;
  const text = "0 0 m 9 9 l S\n".repeat(75_000);

  it("gives a small file no turn it does not need", async () => {
    expect(await turns(file([stream("0 0 m")]))).toBe(0);
  });

  it("gives turns while it reads plain content", async () => {
    // Ten streams of a megabyte each.
    const bytes = file(Array.from({ length: 10 }, () => stream(text)));
    expect(await turns(bytes)).toBeGreaterThan(6);
  });

  it("gives turns while one stream is unpacked", async () => {
    // As a browser does it: every chunk is there at once.
    vi.stubGlobal(
      "DecompressionStream",
      class extends TransformStream<Uint8Array, Uint8Array> {
        constructor() {
          super({
            transform(_, controller) {
              const chunk = new Uint8Array(65_536).fill(0x20);
              for (let i = 0; i < 320; i += 1) controller.enqueue(chunk);
            },
          });
        }
      },
    );
    const bytes = file([stream("x", "/Filter /FlateDecode")]);
    expect(await turns(bytes)).toBeGreaterThan(6);
  });

  it("gives turns between many small streams and objects", async () => {
    const streams = file(Array.from({ length: 6_000 }, () => stream("q Q")));
    expect(await turns(streams)).toBeGreaterThan(6);
    const objects = file(Array.from({ length: 100_000 }, () => "<< /A 1 >>"));
    expect(await turns(objects)).toBeGreaterThan(6);
  });
});
