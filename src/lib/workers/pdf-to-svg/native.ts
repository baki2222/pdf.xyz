/**
 * Runs `mutool convert` for PDF to SVG. The only module here that touches Node.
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
import { open, readdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  AttemptAbortedError,
  isAttemptAbort,
  throwIfAttemptAborted,
} from "../attempt-abort";
import { resolveOnPath as onPath } from "../pdf-structure/native";
import type {
  DrawEnd,
  DrawnPages,
  OpenSvgSource,
  PdfToSvgDeps,
} from "./engine";
import { resolvePdfToSvgConfig } from "./native-config";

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

export function createSvgOpener(
  binary: string,
  seams: PdfToSvgSeams = {},
): OpenSvgSource {
  const exec = seams.exec ?? defaultSvgExec;
  return async (pdf, letters, limits, signal) => {
    throwIfAttemptAborted(signal);
    const home = await mkdtemp(path.join(tmpdir(), "pdfxyz-svg-"));
    const input = path.join(home, "input.pdf");
    // A folder that stays must not cost the visitor the finished pages.
    const close = () =>
      rm(home, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    try {
      await writeFile(input, pdf);
    } catch (error) {
      await close();
      throw error;
    }
    return {
      close,
      async draw(pages, timeoutMs): Promise<DrawnPages> {
        throwIfAttemptAborted(signal);
        const most = pdf.byteLength + limits.runBytes;
        const full = new AbortController();
        const watch = setInterval(() => {
          void folderBytes(home).then(
            (bytes) => bytes > most && full.abort(),
            () => {},
          );
        }, seams.watchMs ?? 250);
        let end: DrawEnd = "done";
        try {
          await exec(binary, mutoolSvgArgs(letters, pages), {
            timeout: timeoutMs,
            signal: signal
              ? AbortSignal.any([signal, full.signal])
              : full.signal,
            cwd: home,
          });
        } catch (error) {
          if (signal?.aborted) throw new AttemptAbortedError();
          const { code, killed } = error as {
            code?: unknown;
            killed?: unknown;
          };
          // No mutool to start is our fault, not the page's.
          if (code === "ENOENT" || code === "EACCES") throw error;
          end = isAttemptAbort(error)
            ? "full"
            : killed === true
              ? "timeout"
              : "failed";
        } finally {
          clearInterval(watch);
        }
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
  const there =
    config.enabled &&
    (config.overridden
      ? (seams.fileExists ?? isFile)(config.binary)
      : (seams.resolveOnPath ?? onPath)(config.binary));
  return {
    ...(there ? { open: createSvgOpener(config.binary, seams) } : {}),
    limits: { maxInputBytes: config.maxInputBytes },
  };
}
