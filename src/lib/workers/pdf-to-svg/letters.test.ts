// @vitest-environment node
// @native-canvas
/**
 * The letters of a PDF in print colours. Ghostscript turns its colours and
 * writes wrong letters into its tables (`../text-layer/gs-letters`); "As text"
 * would write those into the SVG. No Ghostscript here, so its runs are recorded
 * ones or `ghostscriptCopy`; the image's own is asked by `worker:svg-proof`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { ghostscriptCopy } from "@/tests/gs-written-pdf";
import { AttemptAbortedError } from "../attempt-abort";
import { loadNodePdfjs } from "../pdf-office-export/pdfjs-node";
import {
  restoreHere,
  type LettersReader,
} from "../text-layer/after-ghostscript";
import { runPdfToSvg, type PdfToSvgDeps } from "./engine";
import { createToScreenColours } from "./native";
import { inScreenColours } from "./print-colours";
import { lettersPdf } from "./proof-letters";

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(
      path.join(process.cwd(), "src/tests/fixtures/gs-letters", name),
    ),
  );

async function textOf(pdf: Uint8Array): Promise<string> {
  const { getDocument } = await loadNodePdfjs();
  const task = getDocument({ data: pdf.slice(), verbosity: 0 });
  const doc = await task.promise;
  const pages: string[] = [];
  for (let n = 1; n <= doc.numPages; n += 1)
    pages.push(
      (await (await doc.getPage(n)).getTextContent()).items
        .map((item) => ("str" in item ? item.str : ""))
        .join(""),
    );
  await task.destroy();
  return pages.join("\f");
}

/** A Ghostscript that has written `file` when it ends. */
const converter = (
  file: Uint8Array,
  readLetters?: LettersReader,
  { during, most }: { during?: () => void; most?: number } = {},
) =>
  createToScreenColours(
    "gs",
    {
      // The pages here have no picture.
      poppler: async () => ({ stdout: new Uint8Array() }),
      ghostscript: async (_command, args) => {
        writeFileSync(args.at(-2)!.split("=")[1]!, file);
        during?.();
        return { code: 0, timedOut: false };
      },
      ...(readLetters ? { readLetters } : {}),
    },
    most,
  );

/** Five pages in print colours, and what Ghostscript leaves of them. */
const inks = await lettersPdf(true);
const written = await ghostscriptCopy(await lettersPdf(false));

describe("the letters of a PDF in print colours", () => {
  it("health: the pages have inks, and Ghostscript's copy has other letters and none", async () => {
    expect(await textOf(written)).not.toBe(await textOf(inks));
    const read = async (pdf: Uint8Array) =>
      (await inScreenColours(pdf, [1, 2, 3, 4, 5], 0, undefined)).printColours;
    expect(await read(inks)).toBe("kept");
    expect(await read(written)).toBeUndefined();
  });

  it.each(["bengali", "ligature", "lost-table"])(
    "are the original's after a recorded run: %s",
    async (name) => {
      const original = fixture(`${name}.pdf`);
      const copy = fixture(`${name}.deep.pdf`);
      const expected = await textOf(original);
      expect(await textOf(copy)).not.toBe(expected);
      const changed = await converter(copy)(original, [1], 60_000);
      expect(await textOf(changed.pdf)).toBe(expected);
    },
  );

  it("reach mutool, for both choices of letters", async () => {
    const drawn: Uint8Array[] = [];
    const deps: PdfToSvgDeps = {
      toScreenColours: converter(written),
      open: async (pdf) => {
        drawn.push(pdf);
        return {
          draw: async (pages) => ({
            pages: pages.map(
              () =>
                '<svg xmlns="http://www.w3.org/2000/svg" width="9pt" height="9pt" viewBox="0 0 9 9"><path d="M0 0H9V9Z"/></svg>',
            ),
            end: "done",
          }),
          blank: async (_original, asked) => [...asked],
          close: async () => {},
        };
      },
    };
    for (const letters of ["text", "shapes"] as const) {
      const run = await runPdfToSvg(inks, deps, undefined, {
        letters,
        pages: null,
        stem: "p",
      });
      expect(run.ok && run.findings.made).toEqual([1, 2, 3, 4, 5]);
      expect(run.ok && run.findings.printColours).toBeUndefined();
    }
    expect(drawn).toHaveLength(2);
    for (const pdf of drawn) expect(await textOf(pdf)).toBe(await textOf(inks));
  });
});

describe("the checks after Ghostscript read the file with its letters", () => {
  const all = [1, 2, 3, 4, 5];
  const changed = async (change: (doc: PDFDocument) => void) => {
    const doc = await PDFDocument.load(written);
    change(doc);
    return doc.save({ useObjectStreams: false });
  };

  it("the page check", async () => {
    const larger = await changed((doc) => doc.getPage(3).setSize(999, 999));
    expect(
      await inScreenColours(
        inks,
        all,
        60_000,
        converter(written, async () => larger),
      ),
    ).toEqual({ pdf: inks, printColours: "kept", outlines: true });
  });

  it("the second look for print colours", async () => {
    const still = await changed((doc) =>
      doc
        .getPage(3)
        .node.set(
          PDFName.of("Contents"),
          doc.context.register(doc.context.stream("0 1 0 0 k 0 0 9 9 re f")),
        ),
    );
    expect(
      await inScreenColours(
        inks,
        all,
        60_000,
        converter(written, async () => still),
      ),
    ).toEqual({ pdf: still, printColours: "kept", outlines: true });
  });
});

describe("the letters can only help", () => {
  it.each<[string, LettersReader]>([
    ["throws", () => Promise.reject(new Error("no"))],
    ["finds nothing", async () => null],
    ["answers rubbish", async () => new Uint8Array([1, 2, 3])],
  ])("a reader that %s costs no colours", async (_, read) => {
    const asked = vi.fn(read);
    expect(
      await inScreenColours(inks, [1], 60_000, converter(written, asked)),
    ).toEqual({ pdf: written, outlines: false });
    expect(asked).toHaveBeenCalledOnce();
  });

  it("a file past the size limit is not taken", async () => {
    const restored = (await restoreHere(inks, written, { timeoutMs: 1 }))!;
    const most = (n: number) =>
      converter(written, undefined, { most: n })(inks, [1], 60_000);
    expect(restored.length).toBeGreaterThan(written.length);
    expect((await most(written.length)).pdf).toEqual(written);
    expect((await most(restored.length)).pdf).toEqual(restored);
  });

  it("they get what Ghostscript left of the time, and none when it left none", async () => {
    let clock = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    try {
      const asked: number[] = [];
      const read: LettersReader = async (_a, _b, { timeoutMs }) => {
        asked.push(timeoutMs);
        return null;
      };
      const run = (ms: number) =>
        converter(written, read, { during: () => (clock += 1500) })(
          inks,
          [1],
          ms,
        );
      await run(5000);
      expect(asked).toEqual([3500]);
      expect((await run(1500)).pdf).toEqual(written);
      expect(asked).toHaveLength(1);
    } finally {
      now.mockRestore();
    }
  });

  it("a lost attempt ends it, before the letters and in them", async () => {
    const early = new AbortController();
    const read = vi.fn<LettersReader>(async () => null);
    await expect(
      converter(written, read, { during: () => early.abort() })(
        inks,
        [1],
        60_000,
        early.signal,
      ),
    ).rejects.toBeInstanceOf(AttemptAbortedError);
    expect(read).not.toHaveBeenCalled();

    const late = new AbortController();
    const stopped: LettersReader = async (_a, _b, { signal }) => {
      late.abort();
      expect(signal?.aborted).toBe(true);
      throw new AttemptAbortedError();
    };
    await expect(
      inScreenColours(
        inks,
        [1],
        60_000,
        converter(written, stopped),
        late.signal,
      ),
    ).rejects.toBeInstanceOf(AttemptAbortedError);
  });
});
