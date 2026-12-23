// @native-canvas
/**
 * "Wait before printing" and the large margin on a real Chromium, through
 * the production runner, read back from the PDF (audit html-to-pdf#6).
 *
 * WHAT THE WAIT ADDS, measured 2026-12-23. The renderer already gives every
 * page ten seconds on a clock that does not wait, so a plain timer needs no
 * wait at all: the first test pins that, and the page's copy says it. What
 * that clock cannot give is REAL time, which work done frame by frame needs:
 * thirty animation frames are missing at 0 seconds and printed at 2.
 *
 * Runs wherever a Chromium exists; SKIPPED, visibly, where none does.
 */
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  DEFAULT_HTML_RENDER_OPTIONS,
  type HtmlRenderOptions,
} from "@/lib/jobs/html-render-options";
import { RenderTimeoutError } from "./engine";
import { createNativeChromiumPdfRunner, resolveOnPath } from "./native";
import { findChromium } from "./test-chromium";

const BIN = findChromium(resolveOnPath);
const work = mkdtempSync(path.join(tmpdir(), "pdfxyz-wait-"));
afterAll(() => {
  try {
    rmSync(work, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
  } catch {
    /* the OS temp cleaner owns it now */
  }
});

const page = (script: string) =>
  new TextEncoder().encode(
    `<!doctype html><meta charset="utf-8"><body><p>STARTED</p><p id="late">EMPTY</p><script>const draw=(t)=>{document.getElementById("late").textContent=t};${script}</script>`,
  );
/** A chart drawn frame by frame, finished after thirty frames. */
const FRAMES = `let n=0;const f=()=>{if(++n>=30)draw("DRAWN");else requestAnimationFrame(f)};requestAnimationFrame(f)`;

function render(
  html: Uint8Array,
  options: Partial<HtmlRenderOptions>,
  timeoutMs = 60_000,
) {
  return createNativeChromiumPdfRunner(
    {
      enabled: true,
      candidates: [BIN ?? "chromium"],
      overridden: true,
      timeoutMs,
      maxInputBytes: 10 * 1024 * 1024,
      maxOutputBytes: 50 * 1024 * 1024,
      tmpDir: work,
    },
    {
      fileExists: () => true,
      network: {
        resolve: async () => {
          throw new Error("NXDOMAIN");
        },
      },
    },
  ).renderHtml(html, { ...DEFAULT_HTML_RENDER_OPTIONS, ...options });
}

async function read(pdf: Uint8Array) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: new Uint8Array(pdf) });
  const doc = await task.promise;
  const first = await doc.getPage(1);
  const items = (await first.getTextContent()).items.flatMap((i) =>
    "str" in i && i.str.trim() ? [i] : [],
  );
  await task.destroy();
  return {
    text: items.map((i) => i.str).join(" "),
    left: Math.min(...items.map((i) => i.transform[4] as number)),
  };
}

describe.skipIf(!BIN)(
  `real Chromium wait before printing (${BIN ?? "no Chromium found"})`,
  () => {
    it("CONTROL: a 3 second timer is already printed with no wait", async () => {
      const pdf = await render(page(`setTimeout(()=>draw("DRAWN"),3000)`), {});
      expect((await read(pdf)).text).toBe("STARTED DRAWN");
    }, 90_000);

    it("frame by frame drawing is missing with no wait and printed with one", async () => {
      expect((await read(await render(page(FRAMES), {}))).text).toBe(
        "STARTED EMPTY",
      );
      expect(
        (await read(await render(page(FRAMES), { waitSeconds: 3 }))).text,
      ).toBe("STARTED DRAWN");
    }, 120_000);

    it("the total time limit still ends a render whose wait would pass it", async () => {
      await expect(
        render(page(FRAMES), { waitSeconds: 5 }, 3_000),
      ).rejects.toBeInstanceOf(RenderTimeoutError);
    }, 60_000);

    it("a large margin starts the text one inch in", async () => {
      const at = async (margin: "large" | "normal") =>
        (
          await read(
            await render(
              new TextEncoder().encode(
                "<!doctype html><style>body{margin:0}</style><p>EDGE</p>",
              ),
              { pageSize: "A4", margin },
            ),
          )
        ).left;
      expect(Math.abs((await at("large")) - 72)).toBeLessThan(2);
      expect(Math.abs((await at("normal")) - 28.8)).toBeLessThan(2);
    }, 120_000);
  },
);
