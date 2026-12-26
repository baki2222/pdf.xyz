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
import { buildOcrResultMeta } from "@/lib/jobs/ocr";
import { OFFICE_EXPORT_ERROR_CODES } from "@/lib/jobs/office-export-results";
import {
  PDF_OPEN_PASSWORD_TOOLS,
  PDF_WRONG_PASSWORD_CODE,
  PDF_WRONG_PASSWORD_MESSAGE,
} from "@/lib/jobs/pdf-open-password";
import {
  LOCKED_PASSWORD as PASSWORD,
  LOCKED_WORDS as WORDS,
  lockedPdfSet,
  packageParts as parts,
  playedQpdf,
  playedReaders,
} from "@/tests/open-password-chain";
import type { PdfSecurityDeps } from "../pdf-security/engine";
import { hasEncryptEntry } from "../pdf-text/errors";
import { createProcessorRegistry, type OcrRunner } from "./index";

type Tool = (typeof PDF_OPEN_PASSWORD_TOOLS)[number];

let plain: Uint8Array;
let locked: Uint8Array;
let restricted: Uint8Array;

beforeAll(async () => {
  ({ plain, locked, restricted } = await lockedPdfSet());
});

function registry(opts: {
  security?: PdfSecurityDeps | null;
  ocr?: OcrRunner;
}) {
  const calls: string[] = [];
  const reg = createProcessorRegistry({
    ...(opts.security === null
      ? {}
      : { pdfSecurity: opts.security ?? playedQpdf(calls) }),
    ...(opts.ocr
      ? {
          ocr: {
            runner: opts.ocr,
            engines: { ocrmypdf: true, tesseract: true },
          },
        }
      : {}),
    ...playedReaders(),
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

it("health: the five tools are the ones under test", () => {
  expect(PDF_OPEN_PASSWORD_TOOLS).toHaveLength(5);
});

// A minute, not the 5 s default: each case opens AES-256 files in JavaScript and
// reads pages with pdf.js, and three cases passed 5 s on a loaded machine.
describe.each(PDF_OPEN_PASSWORD_TOOLS)(
  "%s: a PDF that needs a password to open",
  { timeout: 60_000 },
  (tool) => {
    it("control: with no password it is refused as password-protected, and qpdf never runs", async () => {
      const { reg, calls } = registry({});
      const result = await reg.resolve(tool)!.process(job(tool, locked));
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error.code).toBe(
        OFFICE_EXPORT_ERROR_CODES.passwordProtected,
      );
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

    // PDF to SVG has no "OCR first": a scan stays a picture, and says so.
    it.skipIf(tool === "pdf-to-svg")(
      "OCR first reads the opened copy, and is never handed the password",
      async () => {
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
      },
    );
  },
);
