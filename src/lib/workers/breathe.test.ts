// @vitest-environment node
import JSZip from "jszip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AttemptAbortedError } from "./attempt-abort";
import { atOnce, inTurns, SLICE_MS } from "./breathe";
import { runChatWithPdf } from "./chat-with-pdf/engine";
import { runEpubToPdf } from "./epub/engine";
import { resolveNativePdfTextExtractor } from "./pdf-text/native";
import { nativeTranslateExtractor } from "./translate/native";
import { runTranslate } from "./translate/engine";
import type { AiProvider } from "./ai/provider";

function* counting(steps: number): Generator<void, string> {
  for (let i = 0; i < steps; i++) yield;
  return "done";
}

/** A clock that moves on by `ms` every time it is read. */
function clock(ms: number) {
  let at = 0;
  vi.spyOn(performance, "now").mockImplementation(() => (at += ms));
}

/** How many turns everything else got while `work` ran. */
async function turnsDuring(work: () => Promise<unknown>): Promise<number> {
  let turns = 0;
  let over = false;
  const beat = () => {
    turns += 1;
    if (!over) setImmediate(beat);
  };
  setImmediate(beat);
  await work();
  over = true;
  return turns;
}

/** `pdftotext` printing `layout`, and `boxes` when asked for the words' places. */
const printing = (layout: string, boxes = "") => ({
  resolveOnPath: () => true,
  exec: async (_: string, args: readonly string[]) =>
    args.includes("-bbox-layout") ? boxes : layout,
  fs: {
    mkdtemp: async () => "made-up",
    writeFile: async () => {},
    rm: async () => {},
  },
});
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
const answering: AiProvider = {
  id: "anthropic",
  model: "claude-sonnet-5",
  complete: async () => ({
    ok: true,
    text: "An answer.",
    model: "claude-sonnet-5",
    usage: { inputTokens: 1, outputTokens: 1 },
  }),
};

afterEach(() => vi.restoreAllMocks());

describe("long work in steps", () => {
  it("gives everything else a turn each time a slice is used up", async () => {
    clock(SLICE_MS);
    let answer = "";
    const turns = await turnsDuring(
      async () => (answer = await inTurns(counting(50))),
    );
    expect(answer).toBe("done");
    expect(turns).toBeGreaterThanOrEqual(50);
  });

  it("does not stop for work that is short", async () => {
    clock(0);
    expect(await turnsDuring(() => inTurns(counting(50)))).toBeLessThan(5);
  });

  it("stops at the next turn once the attempt has been told to", async () => {
    clock(SLICE_MS);
    const attempt = new AbortController();
    let steps = 0;
    function* work(): Generator<void, string> {
      for (; steps < 50; steps++) {
        if (steps === 10) attempt.abort();
        yield;
      }
      return "done";
    }
    await expect(inTurns(work(), attempt.signal)).rejects.toThrow(
      AttemptAbortedError,
    );
    expect(steps).toBe(10);
  });

  it("runs to the end in one go for a caller that cannot wait", () => {
    expect(atOnce(counting(50))).toBe("done");
  });

  it("reads a long PDF's text that way", async () => {
    const page = `${"some words of a page\n".repeat(5_000)}\f`;
    const extract = resolveNativePdfTextExtractor(
      {},
      printing(page.repeat(30)),
    )!;
    clock(SLICE_MS);
    let pages = 0;
    const turns = await turnsDuring(async () => {
      pages = (await extract(new Uint8Array([1]))).pageCount;
    });
    expect(pages).toBe(30);
    // Three megabytes, at most 256 KB and one page between two turns.
    expect(turns).toBeGreaterThanOrEqual(10);
  });

  it("finds a question's pages in a long PDF that way", async () => {
    const pages = Array.from({ length: 40 }, (_, i) => ({
      pageNumber: i + 1,
      text: `words of page ${i + 1} `.repeat(200),
      characterCount: 3_600,
    }));
    const text = pages.map((p) => p.text).join("\n\n");
    clock(SLICE_MS);
    let ok = false;
    const turns = await turnsDuring(async () => {
      const run = await runChatWithPdf(
        PDF,
        { question: "What does page 33 say?" },
        {
          provider: answering,
          extract: async () => ({
            pageCount: 40,
            pages,
            text,
            characterCount: text.length,
            hasText: true,
          }),
        },
      );
      ok = run.ok;
    });
    expect(ok).toBe(true);
    expect(turns).toBeGreaterThanOrEqual(40);
  });

  it("puts a long PDF in reading order for a translation that way", async () => {
    const words =
      '<word xMin="1" yMin="2" xMax="3" yMax="4">Hello</word><word xMin="4" yMin="2" xMax="6" yMax="4">there</word>';
    const seams = printing(
      "Hello there\f".repeat(40),
      `<page width="600" height="800"><flow><block><line>${words}</line></block></flow></page>`.repeat(
        40,
      ),
    );
    clock(SLICE_MS);
    let sent: string | undefined;
    const reading = nativeTranslateExtractor({}, seams)!;
    const turns = await turnsDuring(async () => {
      const read = await reading(PDF);
      sent = read.pages[39]?.send;
    });
    expect(sent).toBe("Hello there");
    // Each page twice: read from the printed words, then put in order.
    expect(turns).toBeGreaterThanOrEqual(80);
    let ok = false;
    const planned = await turnsDuring(async () => {
      const run = await runTranslate(
        PDF,
        { sourceLanguage: "auto", targetLanguage: "es" },
        { provider: answering, extract: reading },
      );
      ok = run.ok;
    });
    expect(ok).toBe(true);
    expect(planned).toBeGreaterThanOrEqual(turns + 40);
  });

  it("opens a long book that way", async () => {
    const names = Array.from({ length: 40 }, (_, i) => `c${i}.xhtml`);
    const zip = new JSZip();
    zip.file("mimetype", "application/epub+zip");
    zip.file(
      "META-INF/container.xml",
      '<container><rootfile full-path="o.opf"/></container>',
    );
    zip.file(
      "o.opf",
      `<package><manifest>${names.map((n) => `<item id="${n}" href="${n}" media-type="application/xhtml+xml"/>`).join("")}</manifest><spine>${names.map((n) => `<itemref idref="${n}"/>`).join("")}</spine></package>`,
    );
    for (const name of names) zip.file(name, "<html/>");
    const book = await zip.generateAsync({ type: "uint8array" });
    let asked = 0;
    clock(SLICE_MS);
    const turns = await turnsDuring(() =>
      runEpubToPdf(book, {
        chromium: {
          renderPackage: async (pkg: { documents: unknown[] }) => {
            asked = pkg.documents.length;
            throw new Error("not run");
          },
        },
      } as unknown as Parameters<typeof runEpubToPdf>[1]),
    );
    expect(asked).toBe(40);
    // Each chapter twice: opened, then read for its links.
    expect(turns).toBeGreaterThanOrEqual(80);
  });
});
