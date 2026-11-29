// @native-canvas
/**
 * Audit wave 2 epub-to-pdf#2 (2026-11-29), at the point of consumption: the
 * anchors book through the REAL engine and the production Chromium runner,
 * the PDF read back with pdf.js (where each target is printed) and pdf-lib
 * (where each link and bookmark opens).
 *
 * Until this date a cross-file note link and a contents entry pointing
 * inside a chapter opened the chapter's FIRST page. Each verdict has a
 * negative control: the same book printed WITHOUT the hidden in-document
 * links (`withAnchorLinks` neutered through the runner's `serve`) must fail
 * on both, so a pass cannot come from a reader that saw nothing.
 *
 * Runs wherever a Chromium exists (`findChromium`); SKIPPED, visibly, where
 * none does. In the worker image the daemon's start-up proof
 * (`provesEpubAnchorLinks`, heartbeat `epubAnchorLinks`) runs the same
 * verdict on the image's Chromium.
 */
import { afterAll, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createNativeChromiumPdfRunner,
  resolveOnPath,
} from "../html-render/native";
import { findChromium } from "../html-render/test-chromium";
import { runEpubToPdf, type EpubRenderDeps } from "./engine";
import { readEpubPdf } from "./proof";
import {
  epubAnchorBook,
  epubAnchorVerdict,
  pdfPageLinks,
  provesEpubAnchorLinks,
} from "./anchor-proof";

const BIN = findChromium(resolveOnPath);
const work = mkdtempSync(path.join(tmpdir(), "pdfxyz-epub-anchors-"));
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

function deps(): EpubRenderDeps {
  return {
    chromium: createNativeChromiumPdfRunner({
      enabled: true,
      candidates: [BIN ?? "chromium"],
      overridden: true,
      timeoutMs: 60_000,
      maxInputBytes: 10 * 1024 * 1024,
      maxOutputBytes: 50 * 1024 * 1024,
      tmpDir: work,
    }),
    limits: { maxInputBytes: 50 * 1024 * 1024, timeoutMs: 60_000 },
  };
}

/** The same runner, with the hidden links taken back out of every chapter. */
function depsWithoutAnchorLinks(): EpubRenderDeps {
  const real = deps();
  const strip = (body: Uint8Array) =>
    new TextEncoder().encode(
      new TextDecoder()
        .decode(body)
        .replace(/<div hidden="hidden" aria-hidden="true">.*?<\/div>/s, ""),
    );
  return {
    ...real,
    chromium: {
      ...real.chromium!,
      renderPackage: (pkg, run) =>
        real.chromium!.renderPackage(
          {
            ...pkg,
            serve: (url) => {
              const served = pkg.serve(url);
              return served ? { ...served, body: strip(served.body) } : served;
            },
          },
          run,
        ),
    },
  };
}

const TIMEOUT_MS = 120_000;

describe.skipIf(!BIN)(
  BIN
    ? "EPUB to PDF: note links and contents entries open their target's page (real Chromium)"
    : "EPUB to PDF anchors (SKIPPED: no Chromium on this host)",
  () => {
    it(
      "the note link and the deep-heading bookmark open the pages the note and the heading print on",
      async () => {
        const run = await runEpubToPdf(await epubAnchorBook(), deps());
        if (!run.ok) throw new Error(run.message);
        const reading = await readEpubPdf(run.output);
        // Health: a long book, so first page and target page can differ.
        expect(reading.pages.length).toBeGreaterThanOrEqual(5);
        expect(
          epubAnchorVerdict(reading, await pdfPageLinks(run.output)),
        ).toEqual([]);
      },
      TIMEOUT_MS,
    );

    it(
      "NEGATIVE: without the hidden links the note link and the bookmark open their chapter's first page, and the verdict says so",
      async () => {
        const run = await runEpubToPdf(
          await epubAnchorBook(),
          depsWithoutAnchorLinks(),
        );
        if (!run.ok) throw new Error(run.message);
        const problems = epubAnchorVerdict(
          await readEpubPdf(run.output),
          await pdfPageLinks(run.output),
        );
        expect(problems.some((p) => p.startsWith("the note link opens"))).toBe(
          true,
        );
        expect(
          problems.some((p) => p.startsWith('the "The deep heading" bookmark')),
        ).toBe(true);
        expect(problems.some((p) => p.startsWith("health"))).toBe(false);
      },
      TIMEOUT_MS,
    );

    it(
      "the start-up proof is true on this Chromium",
      async () => {
        await expect(provesEpubAnchorLinks(deps())).resolves.toBe(true);
      },
      TIMEOUT_MS,
    );
  },
);
