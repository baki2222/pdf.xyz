// @native-canvas
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leftOutIntro } from "@/lib/batch/webpage-copy";
import { joinWebpagePdfs } from "@/lib/batch/webpage-pdf";
import { LEFT_OUT_TITLE } from "@/lib/pdf/left-out-page";
import { DEFAULT_HTML_RENDER_OPTIONS } from "@/lib/jobs/html-render-options";
import { DEFAULT_WEBPAGE_CAPTURE_OPTIONS } from "@/lib/jobs/webpage-capture-options";
import { createNativeChromiumPdfRunner, resolveOnPath } from "./native";
import { findChromium } from "./test-chromium";
import type { PinnedFetch, Resolve } from "./network";

/**
 * Webpage to PDF, several addresses into one PDF (audit webpage-to-pdf#6):
 * the pages are printed by the worker's own renderer on a real Chromium,
 * joined by the browser's own join, and read back by pdf.js, which had no
 * part in either. Skipped, visibly, where no Chromium exists.
 */
const BIN = findChromium(resolveOnPath);
const work = mkdtempSync(path.join(tmpdir(), "pdfxyz-join-"));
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

const page = (head: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8">${head}</head><body>${body}</body></html>`;
const BREAK = `<div style="break-after:page"></div>`;
const PAGES: Record<string, string> = {
  // Three printed pages, a link out, and one to its own last page.
  "/terms": page(
    "<title>Terms &amp; conditions</title>",
    `<h1>Terms heading</h1><p>alpha one</p>
     <a href="https://outside.example/ref">outside</a> <a href="#end">jump</a>${BREAK}
     <h2>Terms middle</h2><p>alpha two</p>${BREAK}<h2 id="end">Terms end</h2><p>alpha three</p>`,
  ),
  // No title of its own; its own link has the same name as the first page's.
  "/untitled": page(
    "",
    `<p>beta one</p><a href="#end">jump</a>${BREAK}<p id="end">beta two</p>`,
  ),
  "/bn": page("<title>শর্তাবলী</title>", "<p>gamma one</p>"),
};
const resolve: Resolve = async () => [{ address: "93.184.215.14", family: 4 }];
const fetch: PinnedFetch = async (url) => ({
  status: PAGES[url.pathname] ? 200 : 404,
  rawHeaders: ["Content-Type", "text/html; charset=utf-8"],
  body: new TextEncoder().encode(PAGES[url.pathname] ?? ""),
});

interface Read {
  texts: string[];
  outline: { title: string; page: number; depth: number }[];
  /** Per page: each link's address, or the 0-based page it goes to. */
  links: (string | number)[][];
  sizes: number[][];
}

async function read(bytes: Uint8Array): Promise<Read> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes) });
  const doc = await task.promise;
  const pageOf = async (dest: unknown): Promise<number> => {
    const explicit =
      typeof dest === "string" ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(explicit)) return -1;
    return typeof explicit[0] === "number"
      ? explicit[0]
      : doc.getPageIndex(explicit[0]);
  };
  const out: Read = { texts: [], outline: [], links: [], sizes: [] };
  for (let i = 1; i <= doc.numPages; i++) {
    const p = await doc.getPage(i);
    const content = await p.getTextContent();
    out.texts.push(
      content.items
        .map((item) => ("str" in item ? item.str : ""))
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    );
    const { width, height } = p.getViewport({ scale: 1 });
    out.sizes.push([Math.round(width), Math.round(height)]);
    const links: (string | number)[] = [];
    for (const a of await p.getAnnotations())
      if (a.subtype === "Link") links.push(a.url ?? (await pageOf(a.dest)));
    out.links.push(links);
  }
  type Item = { title: string; dest: unknown; items: Item[] };
  const walk = async (items: Item[] | null, depth: number): Promise<void> => {
    for (const item of items ?? []) {
      out.outline.push({
        title: item.title,
        page: await pageOf(item.dest),
        depth,
      });
      await walk(item.items, depth + 1);
    }
  };
  await walk((await doc.getOutline()) as Item[] | null, 0);
  await task.destroy();
  return out;
}

describe.skipIf(!BIN)(
  `several addresses joined, on a real Chromium (${BIN ?? "none found"})`,
  () => {
    const address = (p: string) => `https://public.example${p}`;
    const captured: { address: string; blob: Blob }[] = [];

    beforeAll(async () => {
      const runner = createNativeChromiumPdfRunner(
        {
          enabled: true,
          candidates: [BIN ?? "chromium"],
          overridden: true,
          timeoutMs: 60_000,
          maxInputBytes: 10 * 1024 * 1024,
          maxOutputBytes: 50 * 1024 * 1024,
          tmpDir: work,
        },
        { fileExists: () => true, network: { resolve, fetch } },
      );
      for (const p of ["/terms", "/untitled", "/bn"])
        captured.push({
          address: address(p),
          blob: new Blob([
            (await runner.renderUrl(
              address(p),
              DEFAULT_HTML_RENDER_OPTIONS,
              {},
              DEFAULT_WEBPAGE_CAPTURE_OPTIONS,
            )) as BlobPart,
          ]),
        });
    }, 180_000);

    it("keeps the order, gives each page one bookmark by title or address, and keeps the links", async () => {
      const out = await read(await joinWebpagePdfs(captured));
      expect(
        out.texts.map((t) => /(alpha|beta|gamma) \w+/.exec(t)?.[0]),
      ).toEqual([
        "alpha one",
        "alpha two",
        "alpha three",
        "beta one",
        "beta two",
        "gamma one",
      ]);
      expect(out.outline.filter((o) => o.depth === 0)).toEqual([
        { title: "Terms & conditions", page: 0, depth: 0 },
        { title: address("/untitled"), page: 3, depth: 0 },
        { title: "শর্তাবলী", page: 5, depth: 0 },
      ]);
      // The page's own headings stay beneath its bookmark.
      expect(out.outline).toContainEqual({
        title: "Terms end",
        page: 2,
        depth: expect.any(Number) as number,
      });
      expect(out.links[0]).toEqual(["https://outside.example/ref", 2]);
      // The same name in another web page still goes to its own page.
      expect(out.links[3]).toEqual([4]);
    }, 90_000);

    it("names what was left out on one last page, with a bookmark", async () => {
      const leftOut = [
        { name: address("/gone"), reason: "The site answered 404." },
        {
          name: "http://localhost:3000/",
          reason: "Not on the public internet.",
        },
      ];
      const out = await read(await joinWebpagePdfs(captured, leftOut));
      expect(out.texts).toHaveLength(7);
      const last = out.texts[6]!;
      expect(last).toContain(LEFT_OUT_TITLE);
      expect(last).toContain(leftOutIntro(3, 5));
      for (const { name, reason } of leftOut) {
        expect(last).toContain(name);
        expect(last).toContain(reason);
      }
      expect(out.outline.at(-1)).toEqual({
        title: LEFT_OUT_TITLE,
        page: 6,
        depth: 0,
      });
      expect(out.sizes[6]).toEqual(out.sizes[0]);
      // Control: with nothing left out there is no such page.
      const whole = await read(await joinWebpagePdfs(captured));
      expect(whole.texts.join(" ")).not.toContain(LEFT_OUT_TITLE);
    }, 90_000);
  },
);
