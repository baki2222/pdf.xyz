import { readFileSync } from "node:fs";
import {
  expect,
  type Browser,
  type Locator,
  type Page,
  type Route,
} from "@playwright/test";
import { CONSENT_STORAGE_KEY } from "../src/lib/analytics/consent";
import { PDFJS_DOCUMENT_DEFAULTS } from "../src/lib/pdf/wasm-assets";
import { READY_WORKER_STATUS } from "../src/tests/ready-worker-status";
import { injectAxe } from "./axe-inject";
import { waitForHydration } from "./helpers";

/**
 * Webpage to PDF's list of addresses on the served build (audit
 * webpage-to-pdf#6): the worker at the wire, its results real PDFs printed
 * by this browser's own `Page.printToPDF`, as the worker's are, with their
 * outline, links and titles.
 */
export const SITE = "https://site.example";

const sheet = (title: string | null, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8">${title === null ? "" : `<title>${title}</title>`}</head><body>${body}</body></html>`;
const BREAK = `<div style="break-after:page"></div>`;
const PAGES: Record<string, string> = {
  "/terms": sheet(
    "Terms of service",
    `<h1>Terms heading</h1><p>alpha one</p><a href="https://outside.example/ref">out</a> <a href="#end">jump</a>${BREAK}<h2 id="end">Terms end</h2><p>alpha two</p>`,
  ),
  "/privacy": sheet(null, `<p>beta one</p>`),
  "/returns": sheet(
    "Returns policy",
    `<p>gamma one</p><a href="#end">jump</a>${BREAK}<p id="end">gamma two</p>`,
  ),
};

export async function printPages(
  browser: Browser,
): Promise<Record<string, Buffer>> {
  const page = await browser.newPage();
  const out: Record<string, Buffer> = {};
  for (const [path, html] of Object.entries(PAGES)) {
    await page.setContent(html);
    out[path] = await page.pdf({ outline: true, tagged: true });
  }
  await page.close();
  return out;
}

export interface MockWorker {
  /** The address of each job made, in order, with the options it carried. */
  jobs: { url: string; options: Record<string, unknown> }[];
  /** The number of each job stopped. */
  stopped: number[];
  /** Paths whose jobs fail. */
  failing: Set<string>;
  /** Paths whose jobs never end. */
  hanging: Set<string>;
  /** Paths whose job request is answered only once this settles. */
  slow: Map<string, Promise<void>>;
}

const json = (route: Route, body: unknown) =>
  route.fulfill({
    status: 200,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

export async function mockWorker(
  page: Page,
  pdfs: Record<string, Buffer>,
): Promise<MockWorker> {
  const state: MockWorker = {
    jobs: [],
    stopped: [],
    failing: new Set(),
    hanging: new Set(),
    slow: new Map(),
  };
  const pathOf = (n: number) => new URL(state.jobs[n]!.url).pathname;
  const body = (n: number, first = false) => {
    const path = pathOf(n);
    const now = new Date().toISOString();
    const status = first
      ? "queued"
      : state.hanging.has(path)
        ? "processing"
        : state.failing.has(path)
          ? "failed"
          : "completed";
    return {
      jobId: `job_w${n}`,
      tool: "webpage-to-pdf",
      capability: "secure-worker",
      status,
      progress: 0,
      createdAt: now,
      updatedAt: now,
      expiresAt: now,
      retention: { inputTtlMinutes: 0, outputTtlMinutes: 60 },
      ...(status === "failed"
        ? {
            error: {
              code: "processing_failed",
              message: "The site answered with an error (404).",
            },
          }
        : {}),
      ...(status === "completed"
        ? {
            artifacts: [
              {
                artifactId: `art_w${n}`,
                filename: `site.example${path.replaceAll("/", "-")}.pdf`,
                contentType: "application/pdf",
                bytes: pdfs[path]!.length,
                url: `/__e2e/webpage-art/${n}`,
                expiresAt: now,
              },
            ],
          }
        : {}),
    };
  };
  await page.addInitScript(
    (key) => window.localStorage.setItem(key, "denied"),
    CONSENT_STORAGE_KEY,
  );
  await page.route("**/api/worker/status", (route) =>
    json(route, READY_WORKER_STATUS),
  );
  await page.route("**/api/jobs", async (route) => {
    const { options } = route.request().postDataJSON() as {
      options: Record<string, unknown>;
    };
    state.jobs.push({ url: options.url as string, options });
    const n = state.jobs.length - 1;
    await state.slow.get(pathOf(n));
    await json(route, body(n, true));
  });
  await page.route("**/api/jobs/job_w*", async (route) => {
    const n = Number(route.request().url().split("job_w")[1]);
    if (route.request().method() === "DELETE") state.stopped.push(n);
    await json(route, body(n));
  });
  await page.route("**/__e2e/webpage-art/*", (route) =>
    route.fulfill({
      status: 200,
      headers: { "content-type": "application/pdf" },
      body: pdfs[pathOf(Number(route.request().url().split("/").pop()))]!,
    }),
  );
  return state;
}

/** The tool's page with its list open: the box. */
export async function openList(page: Page): Promise<Locator> {
  await page.goto("/tools/webpage-to-pdf");
  const open = page.getByRole("button", { name: "Add several addresses" });
  await waitForHydration(open);
  await open.click();
  const box = page.getByLabel("Web addresses, one per line");
  await expect(box).toBeFocused();
  return box;
}

export async function download(page: Page, button: Locator) {
  const [file] = await Promise.all([
    page.waitForEvent("download"),
    button.click(),
  ]);
  return {
    name: file.suggestedFilename(),
    bytes: readFileSync(await file.path()),
  };
}

export interface ReadPdf {
  texts: string[];
  /** Top-level bookmarks: title and 1-based page. */
  bookmarks: [string, number][];
  /** Per page: each link's address, or the 1-based page it goes to. */
  links: (string | number)[][];
}

/** Read by pdf.js, which had no part in making it. */
export async function readPdf(bytes: Buffer): Promise<ReadPdf> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    disableFontFace: true,
    useWorkerFetch: false,
    ...PDFJS_DOCUMENT_DEFAULTS,
  });
  const doc = await task.promise;
  const pageOf = async (dest: unknown) => {
    const at = typeof dest === "string" ? await doc.getDestination(dest) : dest;
    return Array.isArray(at) ? (await doc.getPageIndex(at[0])) + 1 : 0;
  };
  const out: ReadPdf = { texts: [], bookmarks: [], links: [] };
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const { items } = await page.getTextContent();
    out.texts.push(
      items
        .map((item) => ("str" in item ? item.str : ""))
        .join(" ")
        .replace(/\s+/g, " "),
    );
    const links: (string | number)[] = [];
    for (const a of await page.getAnnotations())
      if (a.subtype === "Link") links.push(a.url ?? (await pageOf(a.dest)));
    out.links.push(links);
  }
  for (const item of (await doc.getOutline()) ?? [])
    out.bookmarks.push([item.title, await pageOf(item.dest)]);
  await task.destroy();
  return out;
}

/** What axe finds inside the page's main part. */
export async function violations(page: Page): Promise<string[]> {
  await injectAxe(page);
  return page.evaluate(async () => {
    const { axe } = window as unknown as {
      axe: {
        run: (
          at: string,
          options: object,
        ) => Promise<{
          violations: { id: string; nodes: { target: string[] }[] }[];
        }>;
      };
    };
    const { violations: found } = await axe.run("main", {
      runOnly: {
        type: "tag",
        values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      },
    });
    return found.map(
      (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`,
    );
  });
}
