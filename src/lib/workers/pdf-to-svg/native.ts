/**
 * Runs `mutool convert` for PDF to SVG, and Ghostscript before it for a PDF in
 * print colours. The only module here that touches Node.
 *
 * WHAT mutool GETS: a fixed list of arguments, never a shell; the PDF under a
 * fixed name in a folder of its own, removed at the end; page numbers this
 * engine counted. It has no network code. Its messages go nowhere: they can
 * quote the document, and what happened is read from its files instead.
 *
 * WHY `convert` and not `draw`: only `convert` honours `text=`, the choice of
 * letters as shapes or as text. And why not poppler's `pdftocairo`, which is in
 * the image too: it writes some pictures upside down or not at all.
 *
 * It writes a page's file when the page is done, so a file that ends in
 * `</svg>` is a whole page, and the first without one is where it stopped.
 */
import { execFile } from "node:child_process";
import {
  open,
  readdir,
  readFile,
  mkdtemp,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  AttemptAbortedError,
  isAttemptAbort,
  throwIfAttemptAborted,
} from "../attempt-abort";
import {
  defaultGhostscriptExec,
  GHOSTSCRIPT_EXIT_OK,
  NO_PAGES_PROCESSED,
  type GhostscriptExec,
} from "../pdf-archive/native";
import { resolveOnPath as onPath } from "../pdf-structure/native";
import {
  pagesWithoutTheirPictures,
  type PopplerExec,
} from "../page-pictures/after-ghostscript";
import {
  mayHavePictures,
  repairHere,
  withReadablePictures,
  type PictureRepairer,
} from "../page-pictures/before-ghostscript";
import {
  restoreHere,
  withOriginalLetters,
  type LettersReader,
} from "../text-layer/after-ghostscript";
import type {
  DrawEnd,
  DrawnPages,
  OpenSvgSource,
  PdfToSvgDeps,
} from "./engine";
import { SVG_LIMITS } from "./limits";
import { resolvePdfToSvgConfig } from "./native-config";
import type { ToScreenColours } from "./print-colours";

type Env = Record<string, string | undefined>;

/** Runs a program to its end; rejects as `execFile` does. */
export type SvgExec = (
  command: string,
  args: readonly string[],
  options: { timeout: number; signal: AbortSignal; cwd: string },
) => Promise<void>;

export interface PdfToSvgSeams {
  resolveOnPath?: (binary: string) => boolean;
  fileExists?: (file: string) => boolean;
  exec?: SvgExec;
  ghostscript?: GhostscriptExec;
  /**
   * Puts the original's letters back after Ghostscript. By default here: this
   * engine already runs in the process that reads the PDF.
   */
  readLetters?: LettersReader;
  /** Makes a picture readable for Ghostscript, by default here as well. */
  repairPictures?: PictureRepairer;
  /** Looks for a picture that Ghostscript left out. */
  poppler?: PopplerExec;
  /** How often the folder's size is read. */
  watchMs?: number;
}

export const defaultSvgExec: SvgExec = (command, args, options) =>
  new Promise((resolve, reject) => {
    execFile(
      command,
      [...args],
      // It says little; more than this is a file it warns about endlessly.
      { ...options, windowsHide: true, maxBuffer: 16 * 1024 * 1024 },
      (error) => (error ? reject(error) : resolve()),
    );
  });

export const mutoolSvgArgs = (
  letters: "shapes" | "text",
  pages: readonly number[],
): string[] => [
  "convert",
  "-F",
  "svg",
  "-O",
  `text=${letters === "shapes" ? "path" : "text"}`,
  "-o",
  "page-%d.svg",
  "input.pdf",
  pages.join(","),
];

/** The longer side of the picture that tells whether a page shows anything. */
const LOOK = 1000;
/** The pages as grey pictures: `draw` numbers the files by the page. */
export const mutoolLookArgs = (pages: readonly number[]): string[] => [
  "draw",
  "-q",
  "-F",
  "pgm",
  "-w",
  String(LOOK),
  "-h",
  String(LOOK),
  "-o",
  "look-%d.pgm",
  "original.pdf",
  pages.join(","),
];

/** Is this a whole grey picture, and all of it white? */
export function isWhitePgm(bytes: Uint8Array): boolean {
  const head = /^P5\s+(?:#[^\n]*\n\s*)*(\d+)\s+(\d+)\s+255\s/.exec(
    Buffer.from(bytes.subarray(0, 256)).toString("latin1"),
  );
  const size = head ? Number(head[1]) * Number(head[2]) : 0;
  const grey = bytes.subarray(head?.[0].length ?? 0);
  return size > 0 && grey.length === size && grey.every((n) => n === 255);
}

/** A page's file, null when it is over the limit, undefined when not whole. */
async function pageFile(
  file: string,
  most: number,
): Promise<string | null | undefined> {
  let handle;
  try {
    handle = await open(file, "r");
  } catch {
    return undefined;
  }
  try {
    const { size } = await handle.stat();
    const tail = Buffer.alloc(Math.min(size, 16));
    await handle.read(tail, 0, tail.length, size - tail.length);
    if (!tail.toString("latin1").trimEnd().endsWith("</svg>")) return undefined;
    return size > most ? null : await handle.readFile({ encoding: "utf8" });
  } finally {
    await handle.close();
  }
}

async function folderBytes(dir: string): Promise<number> {
  const sizes = await Promise.all(
    (await readdir(dir)).map((name) =>
      stat(path.join(dir, name)).then(
        (one) => one.size,
        () => 0,
      ),
    ),
  );
  return sizes.reduce((sum, size) => sum + size, 0);
}

/** Aborts when the folder holds more than `most`; `stop` ends the watching. */
function watchFolder(dir: string, most: number, everyMs = 250) {
  const full = new AbortController();
  const watch = setInterval(() => {
    void folderBytes(dir).then(
      (bytes) => bytes > most && full.abort(),
      () => {},
    );
  }, everyMs);
  return { signal: full.signal, stop: () => clearInterval(watch) };
}

/**
 * Every colour as RGB, and nothing else changed that can be left: no page is
 * turned, no picture made smaller or squeezed again, and a JPEG in screen
 * colours stays the JPEG it is. Measured on 77 pages in the image
 * (Ghostscript 10.00.0). `-dPrinted=false` asks for the layers and notes a
 * screen shows, which are the ones mutool draws; writing to a file would
 * otherwise ask for the printed ones. Not `-dQUIET`: it would keep to itself
 * that it could not read a picture.
 */
export const screenColourArgs = (input: string, output: string): string[] => [
  "-dSAFER",
  "-dNOPAUSE",
  "-dBATCH",
  "-dPrinted=false",
  "-sDEVICE=pdfwrite",
  "-dAutoRotatePages=/None",
  "-dDownsampleColorImages=false",
  "-dDownsampleGrayImages=false",
  "-dDownsampleMonoImages=false",
  "-dAutoFilterColorImages=false",
  // Not /FlateDecode: Ghostscript refuses that name here.
  "-dColorImageFilter=/FlateEncode",
  "-dPassThroughJPEGImages=true",
  "-dCompatibilityLevel=1.7",
  "-sColorConversionStrategy=RGB",
  "-dProcessColorModel=/DeviceRGB",
  `-sOutputFile=${output}`,
  input,
];

/**
 * Ghostscript as `./print-colours` asks for it: the changed PDF, or a throw.
 * It writes wrong letters for the glyphs it copies, which "As text" would show,
 * so the original's are put back in what is left of `timeoutMs`. When that
 * fails the colours stay changed. It can also leave a picture out and end well,
 * so the pages are compared, and those without one are named.
 */
export function createToScreenColours(
  binary: string,
  seams: PdfToSvgSeams = {},
  mostBytes: number = SVG_LIMITS.screenColoursBytes,
): ToScreenColours {
  const exec = seams.ghostscript ?? defaultGhostscriptExec;
  return async (pdf, pages, timeoutMs, signal) => {
    throwIfAttemptAborted(signal);
    const home = await mkdtemp(path.join(tmpdir(), "pdfxyz-svg-gs-"));
    try {
      const upload = path.join(home, "upload.pdf");
      const input = path.join(home, "input.pdf");
      const output = path.join(home, "output.pdf");
      const startedAt = performance.now();
      const left = () => timeoutMs - (performance.now() - startedAt);
      const readable = await withReadablePictures(pdf, {
        repair: seams.repairPictures ?? repairHere,
        timeoutMs,
        ...(signal ? { signal } : {}),
      });
      const repaired = readable !== pdf;
      await writeFile(input, readable);
      if (repaired) await writeFile(upload, pdf);
      const watch = watchFolder(
        home,
        readable.byteLength + (repaired ? pdf.byteLength : 0) + mostBytes,
        seams.watchMs,
      );
      let ran;
      try {
        ran = await exec(binary, screenColourArgs(input, output), {
          timeout: Math.max(1, Math.ceil(repaired ? left() : timeoutMs)),
          maxBuffer: 16 * 1024 * 1024,
          windowsHide: true,
          signal: signal
            ? AbortSignal.any([signal, watch.signal])
            : watch.signal,
        });
      } catch (error) {
        if (signal?.aborted) throw new AttemptAbortedError();
        throw new Error("ghostscript: stopped", {
          cause: isAttemptAbort(error) ? undefined : error,
        });
      } finally {
        watch.stop();
      }
      if (
        ran.code !== GHOSTSCRIPT_EXIT_OK ||
        // It then writes one white page and calls that a success.
        NO_PAGES_PROCESSED.test(ran.diagnostics ?? "") ||
        (await stat(output)).size > mostBytes
      )
        throw new Error("ghostscript: no usable output");
      const written = new Uint8Array(await readFile(output));
      throwIfAttemptAborted(signal);
      const pictures = await pagesWithoutTheirPictures(
        {
          original: repaired ? upload : input,
          copy: output,
          said: ran.diagnostics ?? "",
          // This run keeps every picture's size.
          compareSizes: mayHavePictures(pdf),
          timeoutMs: left(),
          ...(seams.poppler ? { exec: seams.poppler } : {}),
          ...(signal ? { signal } : {}),
        },
        pages,
      );
      const lettered = await withOriginalLetters(pdf, written, {
        read: seams.readLetters ?? restoreHere,
        maxBytes: mostBytes,
        timeoutMs: Math.floor(left()),
        ...(signal ? { signal } : {}),
      });
      return { pdf: lettered, ...pictures };
    } finally {
      // A folder that stays must not cost the visitor the changed PDF.
      await rm(home, { recursive: true, force: true, maxRetries: 5 }).catch(
        () => {},
      );
    }
  };
}

export function createSvgOpener(
  binary: string,
  seams: PdfToSvgSeams = {},
): OpenSvgSource {
  const exec = seams.exec ?? defaultSvgExec;
  return async (pdf, letters, limits, signal) => {
    throwIfAttemptAborted(signal);
    const home = await mkdtemp(path.join(tmpdir(), "pdfxyz-svg-"));
    const input = path.join(home, "input.pdf");
    const close = () =>
      rm(home, { recursive: true, force: true, maxRetries: 5 });
    try {
      await writeFile(input, pdf);
    } catch (error) {
      await close();
      throw error;
    }
    const run = async (
      args: readonly string[],
      timeoutMs: number,
      inputBytes: number,
    ): Promise<DrawEnd> => {
      throwIfAttemptAborted(signal);
      const watch = watchFolder(
        home,
        inputBytes + limits.runBytes,
        seams.watchMs,
      );
      try {
        await exec(binary, args, {
          timeout: Math.ceil(timeoutMs),
          signal: signal
            ? AbortSignal.any([signal, watch.signal])
            : watch.signal,
          cwd: home,
        });
        return "done";
      } catch (error) {
        if (signal?.aborted) throw new AttemptAbortedError();
        const { code, killed } = error as {
          code?: unknown;
          killed?: unknown;
        };
        // No mutool to start is our fault, not the page's.
        if (code === "ENOENT" || code === "EACCES") throw error;
        return isAttemptAbort(error)
          ? "full"
          : killed === true
            ? "timeout"
            : "failed";
      } finally {
        watch.stop();
      }
    };
    return {
      close,
      async blank(original, pages, timeoutMs) {
        if (timeoutMs <= 0) return [];
        const file = path.join(home, "original.pdf");
        await writeFile(file, original);
        const bytes = pdf.byteLength + original.byteLength;
        await run(mutoolLookArgs(pages), timeoutMs, bytes);
        const white: number[] = [];
        for (const page of pages) {
          // A picture that is not there, or not whole, says nothing.
          const look = await readFile(
            path.join(home, `look-${page}.pgm`),
          ).catch(() => null);
          if (look && isWhitePgm(look)) white.push(page);
        }
        return white;
      },
      async draw(pages, timeoutMs, as = letters): Promise<DrawnPages> {
        const end = await run(
          mutoolSvgArgs(as, pages),
          timeoutMs,
          pdf.byteLength,
        );
        const drawn: (string | null)[] = [];
        let whole = true;
        for (let n = 1; n <= pages.length; n++) {
          const file = path.join(home, `page-${n}.svg`);
          const svg = whole
            ? await pageFile(file, limits.pageBytes)
            : undefined;
          if (svg === undefined) whole = false;
          else drawn.push(svg);
          await rm(file, { force: true });
        }
        return { pages: drawn, end };
      },
    };
  };
}

const isFile = (file: string) => existsSync(file) && statSync(file).isFile();

/** The deps that run where they are called: in the child, and in tests. */
export function pdfToSvgDeps(
  env: Env = process.env,
  seams: PdfToSvgSeams = {},
): PdfToSvgDeps {
  const config = resolvePdfToSvgConfig(env);
  const has = (binary: string) =>
    binary.startsWith("/")
      ? (seams.fileExists ?? isFile)(binary)
      : (seams.resolveOnPath ?? onPath)(binary);
  const there = config.enabled && has(config.binary);
  return {
    ...(there ? { open: createSvgOpener(config.binary, seams) } : {}),
    ...(there && has(config.ghostscript)
      ? { toScreenColours: createToScreenColours(config.ghostscript, seams) }
      : {}),
    limits: { maxInputBytes: config.maxInputBytes },
  };
}
