/**
 * Do THIS worker image's HTML to PDF and Webpage to PDF take the large
 * margin and "Wait before printing" (audit html-to-pdf#6)?
 *
 * The layout parser refuses a margin it does not know but leaves unknown
 * KEYS to other parsers, so an image built before `waitSeconds` ignores it
 * and prints at once. The web tier deploys on its own (CLAUDE.md rule 5), so
 * the panel offers both only while the live heartbeat carries
 * `htmlPrintWait: true`, which the daemon publishes from this proof. One
 * flag for the two: they arrive in one image.
 *
 * A pass needs, for BOTH tools through the daemon's own registry:
 *   1. a job with `margin: "large"` and `waitSeconds: 5` reaches the renderer
 *      with both, and the margin prints as one inch (`planPrint`);
 *   2. the same job without them reaches it at the default margin, waiting 0
 *      seconds (an image that always waited would slow every job).
 *
 * WHAT A PASS DOES NOT MEAN: Chromium is a stub (a start-up probe launches
 * no browser). That a real Chromium leaves the page running for the wait and
 * prints what it drew is `wait.chromium.test.ts`.
 */
import type { HtmlRenderOptions } from "@/lib/jobs/html-render-options";
import { createProcessorRegistry } from "../processor";
import type { ChromiumPdfRunner } from "./engine";
import { planPrint } from "./print-params";

const PDF = new TextEncoder().encode(
  "%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n",
);

export async function provesHtmlPrintWait(
  build: typeof createProcessorRegistry = createProcessorRegistry,
): Promise<boolean> {
  try {
    const seen: (HtmlRenderOptions | undefined)[] = [];
    const chromium: ChromiumPdfRunner = {
      renderHtml: async (_html, options) => {
        seen.push(options);
        return PDF;
      },
      renderUrl: async (_url, options) => {
        seen.push(options);
        return PDF;
      },
    };
    const registry = build({ htmlRender: { chromium } });
    const page = new TextEncoder().encode("<!doctype html><p>probe</p>");
    const jobs = [
      {
        tool: "html-to-pdf",
        inputs: [
          {
            fileId: "probe",
            filename: "probe.html",
            contentType: "text/html",
            bytes: page,
            declaredBytes: page.byteLength,
          },
        ],
        options: {},
      },
      {
        tool: "webpage-to-pdf",
        inputs: [],
        options: { url: "https://example.com/" },
      },
    ];
    for (const job of jobs) {
      const processor = registry.resolve(job.tool);
      if (!processor) return false;
      for (const asked of [{ margin: "large", waitSeconds: 5 }, {}]) {
        const result = await processor.process({
          ...job,
          options: { ...job.options, ...asked },
        });
        if (!result.ok) return false;
      }
    }
    if (seen.length !== 4) return false;
    return seen.every((options, i) => {
      if (!options) return false;
      if (i % 2 === 1)
        return options.waitSeconds === 0 && options.margin === "normal";
      const print = planPrint(options).printParams();
      return (
        options.waitSeconds === 5 &&
        print.marginTop === 1 &&
        print.marginBottom === 1 &&
        print.marginLeft === 1 &&
        print.marginRight === 1
      );
    });
  } catch {
    return false;
  }
}
