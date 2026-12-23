// @vitest-environment node
// @native-canvas
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sharedPdfWorker } from "./pdfjs-worker";

/**
 * What the SHIPPED pdf.js does when its worker does not start, and what this
 * module does about it. A Web Worker that fails is not a rejection: pdf.js
 * runs the same script on the page instead ("fake worker"), so documents
 * still open. Only when that script does not download either is `promise`
 * rejected, and pdf.js then keeps the rejected import for every later worker.
 */
describe("the shipped pdf.js, when its worker script does not come", () => {
  const build = path.join(
    process.cwd(),
    "node_modules/pdfjs-dist/legacy/build",
  );
  /**
   * A second pdf.js of the control's own: the class keeps state. Named by its
   * file, since the import below is what tells the suite this file loads it.
   */
  const secondPdfjs = async () =>
    (await import(
      /* @vite-ignore */ `${pathToFileURL(path.join(build, "pdf.mjs")).href}?second`
    )) as typeof import("pdfjs-dist");
  const script = pathToFileURL(path.join(build, "pdf.worker.mjs")).href;
  const missing = pathToFileURL(path.join(build, "no-such.mjs")).href;
  // The worker script leaves its handler here, which would answer for it.
  const page = globalThis as { pdfjsWorker?: unknown };
  let held: unknown;
  beforeEach(() => {
    held = page.pdfjsWorker;
    delete page.pdfjsWorker;
  });
  afterEach(() => {
    page.pdfjsWorker = held;
  });

  it("control: on its own, pdf.js never recovers, though the script is back", async () => {
    const { PDFWorker, GlobalWorkerOptions } = await secondPdfjs();
    GlobalWorkerOptions.workerSrc = missing;
    await expect(new PDFWorker().promise).rejects.toThrow(/fake worker failed/);
    GlobalWorkerOptions.workerSrc = script;
    await expect(new PDFWorker().promise).rejects.toThrow(/no-such/);
  });

  it("the next document gets a worker that starts", async () => {
    const { PDFWorker, GlobalWorkerOptions } =
      await import("pdfjs-dist/legacy/build/pdf.mjs");
    GlobalWorkerOptions.workerSrc = missing;
    const broken = sharedPdfWorker(PDFWorker);
    await expect(broken.promise).rejects.toThrow(/fake worker failed/);
    await new Promise((r) => setTimeout(r, 0));
    GlobalWorkerOptions.workerSrc = script;
    const next = sharedPdfWorker(PDFWorker);
    expect(next).not.toBe(broken);
    // Another address: Chrome does not ask twice for a module that failed.
    expect((PDFWorker as unknown as { workerSrc: string }).workerSrc).toBe(
      `${script}?again`,
    );
    await expect(next.promise).resolves.toBeUndefined();
    next.destroy();
  });
});
