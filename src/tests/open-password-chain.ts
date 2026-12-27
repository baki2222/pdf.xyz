/**
 * Stand-ins for the tests that follow a typed PDF password to the file it
 * gives (audit wave 2: pdf-to-word#8, pdf-to-powerpoint#7,
 * extract-tables#6): a real locked PDF, qpdf played by this repo's own
 * Standard security handler (a wrong password is refused by the arithmetic,
 * not by a string compare), and the poppler readers played by the real page
 * reader over the same bytes. Like poppler, they refuse a file that needs a
 * password, and read one that is only restricted.
 *
 * Loads @napi-rs/canvas through the page reader: a test file that uses it
 * needs the `// @native-canvas` line.
 */
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";
import { openWithPassword } from "@/lib/pdf/security/open-with-password";
import type {
  PdfSecurityDeps,
  QpdfRunner,
} from "@/lib/workers/pdf-security/engine";
import type { PdfOfficeExportDeps } from "@/lib/workers/pdf-office-export/engine";
import { scanPdfPages } from "@/lib/workers/pdf-office-export/page-scan";
import {
  hasEncryptEntry,
  PdfTextOpenError,
} from "@/lib/workers/pdf-text/errors";
import type { PdfToSvgDeps } from "@/lib/workers/pdf-to-svg/engine";
import type { TableExtractDeps } from "@/lib/workers/table-extract/engine";
import { encryptPdf } from "./encrypted-pdf";

export const LOCKED_PASSWORD = "Ledger-canary-2026";
/** The page's words, two columns by two rows. */
export const LOCKED_WORDS = ["Quarter", "Total", "Autumn", "4120"] as const;

/** The page as it is, locked with {@link LOCKED_PASSWORD}, and restricted only. */
export async function lockedPdfSet() {
  const doc = await PDFDocument.create();
  const font = await embedDrawingFont(doc, LOCKED_WORDS);
  const page = doc.addPage([400, 300]);
  LOCKED_WORDS.forEach((w, i) =>
    page.drawText(w, {
      x: i % 2 ? 220 : 50,
      y: i < 2 ? 200 : 170,
      size: 12,
      font,
    }),
  );
  const plain = await doc.save();
  const lock = (userPassword: string) =>
    encryptPdf(plain, {
      userPassword,
      ownerPassword: "owner-only",
      cipher: "aes-256",
    });
  return {
    plain,
    locked: await lock(LOCKED_PASSWORD),
    restricted: await lock(""),
  };
}

/** Every word on page 1 with its place, or poppler's refusal of a locked file. */
async function read(bytes: Uint8Array) {
  if (hasEncryptEntry(bytes)) {
    const opened = await openWithPassword(bytes, "");
    if (opened.kind !== "opened") throw new PdfTextOpenError("needs-password");
    bytes = opened.plain;
  }
  const scan = await scanPdfPages(bytes);
  return scan.pages[0]!.items.flatMap((i) =>
    i.kind === "text"
      ? [{ text: i.runs.map((r) => r.text).join(""), x: i.x, y: i.y }]
      : [],
  );
}

/** qpdf, played; `calls` records each decrypt. */
export function playedQpdf(calls: string[] = []): PdfSecurityDeps {
  const qpdf: QpdfRunner = {
    isEncrypted: async (b) => hasEncryptEntry(b),
    requiresPassword: async (b) =>
      !hasEncryptEntry(b)
        ? "not-encrypted"
        : (await openWithPassword(b, "")).kind === "opened"
          ? "opens-freely"
          : "needs-password",
    protect: async () => {
      throw new Error("never asked to encrypt");
    },
    unlock: async (b, { password }) => {
      calls.push("unlock");
      const o = await openWithPassword(b, password);
      return o.kind === "opened"
        ? { ok: true, output: o.plain }
        : { ok: false, reason: "wrong-password" };
    },
  };
  return { qpdf };
}

/** The conversions' readers, for `createProcessorRegistry`. */
export function playedReaders(): {
  pdfOfficeExport: PdfOfficeExportDeps;
  tableExtract: TableExtractDeps;
  pdfToSvg: PdfToSvgDeps;
} {
  return {
    pdfOfficeExport: {
      extract: async (bytes) => {
        const text = (await read(bytes)).map((w) => w.text).join("  ");
        return {
          pageCount: 1,
          pages: [{ pageNumber: 1, text, characterCount: text.length }],
          text,
          characterCount: text.length,
          hasText: text.length > 0,
        };
      },
      extractFlow: async (bytes) => ({
        pageCount: 1,
        pages: [
          {
            pageNumber: 1,
            paragraphs: (await read(bytes)).map((w) => [w.text]),
          },
        ],
      }),
      scanPages: scanPdfPages,
    },
    // mutool, played: the page's words as text, one drawing for each page.
    pdfToSvg: {
      open: async (bytes) => {
        const words = await read(bytes);
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="400pt" height="300pt" viewBox="0 0 400 300">\n${words
          .map(
            (w) =>
              `<text xml:space="preserve" transform="matrix(12 0 0 12 0 0)" font-size="1" font-family="Noto Sans"><tspan y="${w.y / 12}" x="${w.x / 12}">${w.text}</tspan></text>\n`,
          )
          .join("")}</svg>\n`;
        return {
          draw: async (pages) => ({ pages: pages.map(() => svg), end: "done" }),
          blank: async (_original, asked) => [...asked],
          close: async () => {},
        };
      },
    },
    tableExtract: {
      extractLayout: async (bytes) => ({
        pageCount: 1,
        pages: [
          {
            pageNumber: 1,
            width: 400,
            height: 300,
            items: (await read(bytes)).map((w) => ({
              text: w.text,
              x: w.x,
              y: 300 - w.y,
              width: 40,
              height: 10,
            })),
          },
        ],
      }),
    },
  };
}

/** Every XML and CSV part of a produced package, or a whole SVG; else a throw. */
export async function packageParts(bytes: Uint8Array): Promise<string> {
  const start = new TextDecoder().decode(bytes.subarray(0, 5));
  if (start === "<svg ") return new TextDecoder().decode(bytes);
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files).filter((n) => /\.(xml|csv)$/.test(n));
  if (names.length === 0) throw new Error("no XML or CSV part to read");
  return (
    await Promise.all(names.map((n) => zip.file(n)!.async("string")))
  ).join("\n");
}
