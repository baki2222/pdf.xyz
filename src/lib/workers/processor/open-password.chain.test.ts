// @vitest-environment node
// @native-canvas
/**
 * A PDF that needs a password to open, converted in ONE job with the password
 * typed on the page (audit wave 2: pdf-to-word#8, pdf-to-powerpoint#7,
 * extract-tables#6). Until 2026-12-23 the four conversions refused it and sent
 * the person to Unlock PDF first, then back here with the copy.
 *
 * Driven through the real registry, over a REAL encrypted PDF (AES-256, made
 * by `encryptPdf`), and each test reads the file the job produced. Played:
 * qpdf, by this repo's own Standard security handler (so the wrong password
 * is refused by the arithmetic, not by a string compare), and the two poppler
 * readers, by the real page reader over the same bytes; like poppler, they
 * refuse a file that is still encrypted. The real qpdf and poppler are run by
 * `pnpm worker:open-password-proof` in the worker image.
 */
import { beforeAll, describe, expect, it } from "vitest";
import JSZip from "jszip";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { buildOcrResultMeta } from "@/lib/jobs/ocr";
import { OFFICE_EXPORT_ERROR_CODES } from "@/lib/jobs/office-export-results";
import {
  PDF_WRONG_PASSWORD_CODE,
  PDF_WRONG_PASSWORD_MESSAGE,
} from "@/lib/jobs/pdf-open-password";
import { openWithPassword } from "@/lib/pdf/security/open-with-password";
import { encryptPdf } from "@/tests/encrypted-pdf";
import type { PdfSecurityDeps, QpdfRunner } from "../pdf-security/engine";
import { scanPdfPages } from "../pdf-office-export/page-scan";
import { hasEncryptEntry, PdfTextOpenError } from "../pdf-text/errors";
import { createProcessorRegistry, type OcrRunner } from "./index";

const PASSWORD = "Ledger-canary-2026";
const WORDS = ["Quarter", "Total", "Autumn", "4120"];

const TOOLS = [
  "pdf-to-word",
  "pdf-to-excel",
  "pdf-to-powerpoint",
  "extract-tables",
] as const;
type Tool = (typeof TOOLS)[number];

let plain: Uint8Array;
let locked: Uint8Array;
let restricted: Uint8Array;

beforeAll(async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([400, 300]);
  WORDS.forEach((w, i) =>
    page.drawText(w, {
      x: i % 2 ? 220 : 50,
      y: i < 2 ? 200 : 170,
      size: 12,
      font,
    }),
  );
  plain = await doc.save();
  const cipher = "aes-256" as const;
  locked = await encryptPdf(plain, {
    userPassword: PASSWORD,
    ownerPassword: "owner-only",
    cipher,
  });
  restricted = await encryptPdf(plain, {
    userPassword: "",
    ownerPassword: "owner-only",
    cipher,
  });
});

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

function security(calls: string[]): PdfSecurityDeps {
  const open = async (bytes: Uint8Array, pw: string) =>
    openWithPassword(bytes, pw);
  const qpdf: QpdfRunner = {
    isEncrypted: async (b) => hasEncryptEntry(b),
    requiresPassword: async (b) =>
      !hasEncryptEntry(b)
        ? "not-encrypted"
        : (await open(b, "")).kind === "opened"
          ? "opens-freely"
          : "needs-password",
    protect: async () => {
      throw new Error("never asked to encrypt");
    },
    unlock: async (b, { password }) => {
      calls.push("unlock");
      const o = await open(b, password);
      return o.kind === "opened"
        ? { ok: true, output: o.plain }
        : { ok: false, reason: "wrong-password" };
    },
  };
  return { qpdf };
}

function registry(opts: {
  security?: PdfSecurityDeps | null;
  ocr?: OcrRunner;
}) {
  const calls: string[] = [];
  const pages = async (bytes: Uint8Array) => {
    const text = (await read(bytes)).map((w) => w.text).join("  ");
    return {
      pageCount: 1,
      pages: [{ pageNumber: 1, text, characterCount: text.length }],
      text,
      characterCount: text.length,
      hasText: text.length > 0,
    };
  };
  const reg = createProcessorRegistry({
    ...(opts.security === null
      ? {}
      : { pdfSecurity: opts.security ?? security(calls) }),
    ...(opts.ocr
      ? {
          ocr: {
            runner: opts.ocr,
            engines: { ocrmypdf: true, tesseract: true },
          },
        }
      : {}),
    pdfOfficeExport: {
      extract: pages,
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
  });
  return { reg, calls };
}

const job = (tool: Tool, bytes: Uint8Array, options = {}) => ({
  tool,
  options,
  inputs: [
    {
      fileId: "f",
      filename: "ledger.pdf",
      contentType: "application/pdf",
      bytes,
    },
  ],
});

/** Every XML and CSV part of the produced package. */
async function parts(bytes: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.keys(zip.files).filter((n) => /\.(xml|csv)$/.test(n));
  expect(names.length).toBeGreaterThan(0);
  return (
    await Promise.all(names.map((n) => zip.file(n)!.async("string")))
  ).join("\n");
}

describe.each(TOOLS)("%s: a PDF that needs a password to open", (tool) => {
  it("control: with no password it is refused as password-protected, and qpdf never runs", async () => {
    const { reg, calls } = registry({});
    const result = await reg.resolve(tool)!.process(job(tool, locked));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe(OFFICE_EXPORT_ERROR_CODES.passwordProtected);
    expect(result.error.retryable).toBe(false);
    expect(calls).toEqual([]);
  });

  it("with its password, the downloaded file holds the words, and the password is in nothing returned", async () => {
    const { reg, calls } = registry({});
    const result = await reg
      .resolve(tool)!
      .process(job(tool, locked, { password: PASSWORD }));
    expect(result.ok, JSON.stringify(result)).toBe(true);
    if (!result.ok) return;
    const text = await parts(result.artifacts[0]!.bytes);
    for (const word of WORDS) expect(text).toContain(word);
    expect(text).not.toContain(PASSWORD);
    expect(calls).toEqual(["unlock"]);
    const { artifacts, ...record } = result;
    expect(
      JSON.stringify([record, artifacts.map((a) => a.filename)]),
    ).not.toContain(PASSWORD);
  });

  it("a wrong password has its own final answer, which does not repeat it", async () => {
    const { reg } = registry({});
    const typed = `${PASSWORD}-x`;
    const result = await reg
      .resolve(tool)!
      .process(job(tool, locked, { password: typed }));
    expect(result).toEqual({
      ok: false,
      error: {
        code: PDF_WRONG_PASSWORD_CODE,
        message: PDF_WRONG_PASSWORD_MESSAGE,
        retryable: false,
      },
    });
  });

  it("a password sent with a file that opens without one changes nothing", async () => {
    for (const bytes of [plain, restricted]) {
      const { reg } = registry({});
      const result = await reg
        .resolve(tool)!
        .process(job(tool, bytes, { password: "not-needed" }));
      // The page reader under PowerPoint and Word reads both; so does poppler.
      expect(result.ok, JSON.stringify(result)).toBe(true);
      if (result.ok)
        expect(await parts(result.artifacts[0]!.bytes)).toContain("Autumn");
    }
  });

  it("a malformed password is refused before anything runs", async () => {
    for (const bad of ["", 7, null, "a\nb", "x".repeat(200)]) {
      const { reg, calls } = registry({});
      const result = await reg
        .resolve(tool)!
        .process(job(tool, locked, { password: bad }));
      expect(result.ok, String(bad)).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("invalid_request");
        expect(result.error.retryable).toBe(false);
      }
      expect(calls).toEqual([]);
    }
  });

  it("a worker without qpdf says so instead of calling the password wrong", async () => {
    const { reg } = registry({ security: null });
    const result = await reg
      .resolve(tool)!
      .process(job(tool, locked, { password: PASSWORD }));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe("not_implemented");
      expect(result.error.retryable).toBe(false);
    }
  });

  it("OCR first reads the opened copy, and is never handed the password", async () => {
    const seen: { encrypted: boolean; options: string }[] = [];
    const ocr: OcrRunner = async (input) => {
      const bytes = input.inputs[0]!.bytes;
      seen.push({
        encrypted: hasEncryptEntry(bytes),
        options: JSON.stringify(input.options),
      });
      return {
        artifacts: [
          { filename: "o.pdf", contentType: "application/pdf", bytes },
        ],
        meta: buildOcrResultMeta({
          engine: "ocrmypdf",
          languages: input.options.languages,
          outputMode: input.options.outputMode,
          producedSearchablePdf: true,
          producedTextSidecar: false,
          pageCount: 1,
        }),
      };
    };
    const { reg, calls } = registry({ ocr });
    const result = await reg.resolve(tool)!.process(
      job(tool, locked, {
        password: PASSWORD,
        ocr: true,
        languages: ["eng"],
      }),
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.encrypted).toBe(false);
    expect(seen[0]!.options).not.toContain(PASSWORD);
    expect(calls).toEqual(["unlock"]);
  });
});
