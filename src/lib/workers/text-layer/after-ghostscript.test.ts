// @vitest-environment node
// @native-canvas
/**
 * The step where it stands: in both runners of Ghostscript, in the size a
 * target ladder weighs, in a process of its own, and in the start-up proof.
 * No Ghostscript here, so its runs are recorded ones or `ghostscriptCopy`.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  decodePDFRawStream,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
} from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { encryptPdf, type EncryptCipher } from "@/tests/encrypted-pdf";
import { ghostscriptCopy } from "@/tests/gs-written-pdf";
import { AttemptAbortedError } from "../attempt-abort";
import {
  looksLikePdf,
  runCompression,
  type CompressionDeps,
} from "../compression/engine";
import { createNativeCompressor, type NativeFs } from "../compression/native";
import { resolveNativeCompressionConfig } from "../compression/native-config";
import {
  isolatedCompressionSeams,
  isolatedGhostscriptSeams,
  readsInChild,
} from "../isolate/deps";
import { ISOLATED_START_MS } from "../isolate/limits";
import { startIsolation, stopIsolation } from "../isolate/runner";
import { createNativeGhostscriptPdfARunner } from "../pdf-archive/native";
import { resolveNativePdfArchiveConfig } from "../pdf-archive/native-config";
import { loadNodePdfjs } from "../pdf-office-export/pdfjs-node";
import {
  restoreHere,
  withOriginalLetters,
  type LettersReader,
} from "./after-ghostscript";
import {
  compressLettersProblem,
  controlHolds,
  LETTERS_PROBE_WORDS,
  lettersProbePdf,
  missingWords,
  pdfaLettersProblem,
  PAGES_GHOSTSCRIPT_BREAKS,
  provesLettersKept,
} from "./letters-capability";

const fixture = (name: string) =>
  new Uint8Array(
    readFileSync(
      path.join(process.cwd(), "src/tests/fixtures/gs-letters", name),
    ),
  );
const original = fixture("bengali.pdf");
const written = fixture("bengali.deep.pdf");
const archived = fixture("bengali.pdfa.pdf");
const untouched: LettersReader = async () => null;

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

/** A disk on which Ghostscript has already written `file`. */
const disk = (file: Uint8Array): NativeFs => ({
  mkdtemp: async () => "/tmp/one",
  writeFile: async () => {},
  readFile: async () => file.slice(),
  rm: async () => {},
});
const compressor = (
  file: Uint8Array,
  readLetters?: LettersReader,
  env: Record<string, string> = {},
) =>
  createNativeCompressor(resolveNativeCompressionConfig(env), {
    exec: async () => {},
    fs: disk(file),
    ...(readLetters ? { readLetters } : {}),
  });
const archiver = (file: Uint8Array, readLetters?: LettersReader) =>
  createNativeGhostscriptPdfARunner(resolveNativePdfArchiveConfig({}), {
    exec: async () => ({ code: 0, timedOut: false }),
    fs: disk(file),
    resolveOnPath: () => false,
    ...(readLetters ? { readLetters } : {}),
  });
const deep = {
  engine: "ghostscript",
  options: { profile: "deep", targetDpi: 150 },
} as const;

describe("both tools that run Ghostscript", () => {
  it("Compress PDF, in colour and in gray, hands over the original's letters", async () => {
    const expected = await textOf(original);
    expect(await textOf(written)).not.toBe(expected);
    for (const grayscale of [false, true])
      expect(
        await textOf(
          await compressor(written)(original, {
            ...deep,
            options: { ...deep.options, grayscale },
          }),
        ),
      ).toBe(expected);
  });

  it("PDF to PDF/A does, at each level", async () => {
    const expected = await textOf(original);
    expect(await textOf(archived)).not.toBe(expected);
    for (const standard of ["PDF/A-1b", "PDF/A-2b", "PDF/A-3b"] as const) {
      const { bytes } = await archiver(archived).convertToPdfA(original, {
        standard,
      });
      expect(await textOf(bytes)).toBe(expected);
    }
  });

  it("only after Ghostscript: another engine's file is its own", async () => {
    const read = vi.fn(untouched);
    await compressor(written, read)(original, { ...deep, engine: "qpdf" });
    expect(read).not.toHaveBeenCalled();
    await compressor(written, read)(original, deep);
    expect(read).toHaveBeenCalledOnce();
  });

  it("a target size weighs the file with its letters", async () => {
    const restored = (await restoreHere(original, written, {
      timeoutMs: 1000,
    }))!;
    // Between the two sizes: Ghostscript's own file would have fitted.
    expect(restored.length).toBeGreaterThan(written.length);
    const large = new Uint8Array(40_000);
    large.set(original);
    const run = async (readLetters: LettersReader) => {
      const deps: CompressionDeps = {
        tools: { ghostscript: true, qpdf: false, mutool: false },
        native: compressor(written, readLetters),
        check: async () => ({
          pagesIn: { ok: true, count: 1 },
          pagesOut: { ok: true, count: 1 },
        }),
      } as unknown as CompressionDeps;
      const result = await runCompression(
        large,
        {
          profile: "deep",
          targetDpi: 150,
          targetBytes: written.length,
        },
        deps,
      );
      return result.ok && result.meta.target?.met;
    };
    expect(await run(untouched)).toBe(true);
    expect(await run(restoreHere)).toBe(false);
  });
});

describe("an original with restrictions", () => {
  const run = { timeoutMs: 1000 };
  const lock = (cipher: EncryptCipher, userPassword: string) =>
    encryptPdf(original, { userPassword, ownerPassword: "owner", cipher });

  // Ghostscript opens a file that needs no password to open, so its letters
  // are lost like any other's.
  it.each(["rc4-128", "aes-128", "aes-256"] as const)(
    "%s, opened without a password: its letters are read too",
    async (cipher) => {
      const locked = await lock(cipher, "");
      const restored = await restoreHere(locked, written, run);
      expect(await textOf(restored!)).toBe(await textOf(original));
    },
  );

  it("one that needs its password gives nothing", async () => {
    const locked = await lock("aes-256", "secret");
    expect(await restoreHere(locked, written, run)).toBeNull();
  });
});

describe("it can only help", () => {
  const options = { timeoutMs: 1000, maxBytes: 1e6 };

  it("a reader that fails, stops or answers rubbish leaves Ghostscript's file", async () => {
    const readers: LettersReader[] = [
      untouched,
      async () => {
        throw new Error("no");
      },
      async () => new Uint8Array([1, 2, 3]),
    ];
    for (const read of readers) {
      expect(
        await withOriginalLetters(original, written, { ...options, read }),
      ).toBe(written);
      expect(await compressor(written, read)(original, deep)).toEqual(written);
      expect(
        (
          await archiver(archived, read).convertToPdfA(original, {
            standard: "PDF/A-2b",
          })
        ).bytes,
      ).toEqual(archived);
    }
    // An upload that is no PDF at all, through the real reader.
    expect(
      await withOriginalLetters(new Uint8Array(9), written, {
        ...options,
        read: restoreHere,
      }),
    ).toBe(written);
  });

  it("a file that would pass the size limit is not taken", async () => {
    expect(
      await withOriginalLetters(original, written, {
        ...options,
        maxBytes: written.length,
        read: restoreHere,
      }),
    ).toBe(written);
  });

  it("no time left, or no font: nobody is asked", async () => {
    const read = vi.fn(untouched);
    await withOriginalLetters(original, written, {
      ...options,
      timeoutMs: 0,
      read,
    });
    const scan = new TextEncoder().encode(
      "%PDF-1.7\n1 0 obj\n<</Subtype/Image>>\nendobj\n%%EOF\n",
    );
    // Long enough to pass for a PDF, so that only its want of a font decides.
    expect(looksLikePdf(scan)).toBe(true);
    await withOriginalLetters(original, scan, { ...options, read });
    expect(read).not.toHaveBeenCalled();
  });

  it("it gets what Ghostscript left of the job's time, in both tools", async () => {
    let clock = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    try {
      const asked: number[] = [];
      const readLetters: LettersReader = async (_a, _b, { timeoutMs }) => {
        asked.push(timeoutMs);
        return null;
      };
      // Ghostscript takes 1,500 of the 5,000.
      const compression = resolveNativeCompressionConfig({});
      await createNativeCompressor(compression, {
        exec: async () => {
          clock += 1500;
        },
        fs: disk(written),
        readLetters,
      })(original, { ...deep, timeoutMs: 5000 });
      await createNativeGhostscriptPdfARunner(
        { ...resolveNativePdfArchiveConfig({}), timeoutMs: 5000 },
        {
          exec: async () => {
            clock += 1500;
            return { code: 0, timedOut: false };
          },
          fs: disk(archived),
          resolveOnPath: () => false,
          readLetters,
        },
      ).convertToPdfA(original, { standard: "PDF/A-2b" });
      expect(asked).toEqual([3500, 3500]);
    } finally {
      now.mockRestore();
    }
  });

  it("each tool's own size limit holds for the file with its letters", async () => {
    const compress = (maxOutputBytes: number) =>
      createNativeCompressor(
        { ...resolveNativeCompressionConfig({}), maxOutputBytes },
        { exec: async () => {}, fs: disk(written) },
      )(original, deep);
    const archive = async (maxOutputBytes: number) =>
      (
        await createNativeGhostscriptPdfARunner(
          { ...resolveNativePdfArchiveConfig({}), maxOutputBytes },
          {
            exec: async () => ({ code: 0, timedOut: false }),
            fs: disk(archived),
            resolveOnPath: () => false,
          },
        ).convertToPdfA(original, { standard: "PDF/A-2b" })
      ).bytes;
    expect(await compress(written.length)).toEqual(written);
    expect(await archive(archived.length)).toEqual(archived);
    // Control: with room, the letters are put back.
    expect(await compress(1e6)).not.toEqual(written);
    expect(await archive(1e6)).not.toEqual(archived);
  });

  it("a copy whose only table was left out is read too", async () => {
    const copy = fixture("lost-table.deep.pdf");
    expect(Buffer.from(copy).includes("/ToUnicode")).toBe(false);
    const read = vi.fn(untouched);
    await withOriginalLetters(fixture("lost-table.pdf"), copy, {
      ...options,
      read,
    });
    expect(read).toHaveBeenCalledOnce();
  });

  it("a lost attempt is not swallowed", async () => {
    await expect(
      withOriginalLetters(original, written, {
        ...options,
        read: async () => {
          throw new AttemptAbortedError();
        },
      }),
    ).rejects.toBeInstanceOf(AttemptAbortedError);
  });
});

describe("in a process of its own", () => {
  beforeAll(async () => {
    expect(await startIsolation()).toBe(true);
  }, 60_000);
  afterAll(() => stopIsolation());

  it("gives the same file, for both tools", async () => {
    const readers = [
      isolatedCompressionSeams().readLetters,
      isolatedGhostscriptSeams().readLetters,
    ];
    const run = { timeoutMs: 60_000 };
    for (const read of readers) {
      expect(readsInChild(read)).toBe(true);
      expect(await read(original, written, run)).toEqual(
        await restoreHere(original, written, run),
      );
      // An answer, not a crash: no letters to change, and no PDF.
      expect(await read(original, original, run)).toBeNull();
      expect(await read(new Uint8Array(9), written, run)).toBeNull();
    }
  }, 60_000);

  it.each([
    { left: 40_000, limits: [ISOLATED_START_MS, 25_000] },
    { left: 20_000, limits: [20_000, 5_000] },
  ])(
    "a slow start comes out of the $left ms left, not on top of them",
    async ({ left, limits }) => {
      const { readLetters } = isolatedCompressionSeams();
      // A clock of its own: the start takes 15,000 of it.
      let clock = 0;
      const armed: number[] = [];
      const real = globalThis.setTimeout;
      const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
      const timers = vi.spyOn(globalThis, "setTimeout").mockImplementation(((
        run: () => void,
        ms = 0,
        ...rest: []
      ) => {
        if (ms > 1000 && armed.push(ms) === 1) clock += 15_000;
        return real(run, ms, ...rest);
      }) as never);
      try {
        await readLetters(original, written, { timeoutMs: left });
      } finally {
        timers.mockRestore();
        now.mockRestore();
      }
      // The start's limit, then the job's: what is left.
      expect(armed).toEqual(limits);
    },
    60_000,
  );

  it("is ended at its limit, and Ghostscript's file stays", async () => {
    const { readLetters } = isolatedCompressionSeams(process.env, {
      entry: path.resolve(__dirname, "../../../tests/isolate/bad.child.ts"),
      wallMs: 300,
    });
    const spins = new TextEncoder().encode("%PDF-1.7 JOB:spin");
    const run = { timeoutMs: 60_000 };
    await expect(readLetters(spins, written, run)).rejects.toMatchObject({
      name: "ReadStoppedError",
      at: "timeout",
    });
    expect(
      await withOriginalLetters(spins, written, {
        ...run,
        maxBytes: 1e6,
        read: readLetters,
      }),
    ).toBe(written);
  }, 60_000);
});

describe("the start-up proof", () => {
  const BREAKS: readonly number[] = PAGES_GHOSTSCRIPT_BREAKS;
  const PDFA = {
    ok: true,
    problems: [],
    part: "2",
    conformance: "B",
  };
  const seams = async (readLetters: LettersReader = restoreHere) => {
    const copy = await ghostscriptCopy(lettersProbePdf());
    return {
      compression: {
        tools: { ghostscript: true, qpdf: false, mutool: false },
        native: compressor(copy, readLetters),
      } as CompressionDeps,
      pdfArchive: {
        ghostscript: archiver(copy, readLetters),
        inspectOutput: async () => PDFA,
      } as never,
      readText: textOf,
    };
  };

  it("health: the probe has each word, and Ghostscript's copy breaks one on every page it is said to", async () => {
    const text = await textOf(lettersProbePdf());
    expect(missingWords(text)).toBeNull();
    const broken = (
      await textOf(await ghostscriptCopy(lettersProbePdf()))
    ).split("\f");
    expect(
      LETTERS_PROBE_WORDS.map((words, n) =>
        words.every((word) => broken[n]!.includes(word)),
      ),
    ).toEqual([1, 2, 3, 4, 5].map((n) => !BREAKS.includes(n)));
    expect(BREAKS).toHaveLength(4);
  });

  it("the last page's table is one Ghostscript leaves out, the others' are not", async () => {
    // More than a hundred lines in one block, as in the 24 recorded fonts
    // that came back with none; the page would read right otherwise.
    const doc = await PDFDocument.load(lettersProbePdf());
    const blocks = doc.getPages().map((page) => {
      const fonts = page.node.Resources()!.lookup(PDFName.of("Font"), PDFDict);
      return Math.max(
        ...fonts.values().flatMap((ref) => {
          const font = doc.context.lookup(ref, PDFDict);
          const table = font.lookup(PDFName.of("ToUnicode"));
          if (!(table instanceof PDFRawStream)) return [0];
          const text = Buffer.from(decodePDFRawStream(table).decode()).toString(
            "latin1",
          );
          return [...text.matchAll(/(\d+)\s+beginbf/g)].map((m) =>
            Number(m[1]),
          );
        }),
      );
    });
    expect(blocks.map((lines) => lines > 100)).toEqual([
      false,
      false,
      false,
      false,
      true,
    ]);
  });

  it("passes with the step, through both tools", async () => {
    const given = await seams();
    expect(await compressLettersProblem({}, given)).toBeNull();
    expect(await pdfaLettersProblem({}, given)).toBeNull();
    expect(await provesLettersKept({}, given)).toBe(true);
  });

  it("CONTROL: fails without it, naming each page's word, in each tool alone", async () => {
    const bare = await seams(untouched);
    const good = await seams();
    expect(await compressLettersProblem({}, bare)).toMatch(
      /^Compress PDF lost .* on page 1, .* on page 5$/,
    );
    expect(await pdfaLettersProblem({}, bare)).toMatch(
      /^PDF to PDF\/A lost .* on page 1, .* on page 5$/,
    );
    for (const mixed of [
      { ...good, compression: bare.compression },
      { ...good, pdfArchive: bare.pdfArchive },
    ])
      expect(await provesLettersKept({}, mixed)).toBe(false);
  });

  it("the image's control holds only when every one of those pages is broken", () => {
    const all = "lost a on page 1, b on page 2, c on page 4, d on page 5";
    expect(controlHolds(all)).toBe(true);
    for (const n of BREAKS)
      expect(controlHolds(all.replace(`page ${n}`, "page 9"))).toBe(false);
    expect(controlHolds(null)).toBe(false);
  });

  it("is false where there is no Ghostscript, and past its time", async () => {
    expect(
      await provesLettersKept({}, { ...(await seams()), pdfArchive: {} }),
    ).toBe(false);
    expect(
      await provesLettersKept(
        {},
        { ...(await seams()), readText: () => new Promise(() => {}) },
        20,
      ),
    ).toBe(false);
  });
});
