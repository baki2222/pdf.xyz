// @vitest-environment node
/**
 * Audit wave 2 word-to-pdf#7: Word to PDF's "PDF type" (standard, tagged,
 * PDF/A-2b), followed along the composed chain from the panel's request to
 * the argument soffice is started with, and back to what the engine delivers.
 * What LibreOffice then writes is the in-image proof's
 * (`pnpm worker:office-input-proof`).
 */
import { describe, expect, it } from "vitest";
import { parseCreateJobRequest } from "@/lib/jobs/validation";
import { declaredPdfA } from "@/tests/pdfa-fixtures";
import { officeJobOptions } from "../office-conversion-client";
import { createOfficeConversionProcessor } from "../processor/office-conversion";
import { pdfaProofInput } from "../pdf-archive/image-proof";
import { createNativeLibreOfficePdfRunner } from "./native";
import { resolveNativeOfficeConversionConfig } from "./native-config";
import {
  WORD_PDF_TYPES,
  WORD_PDF_TYPE_OPTION,
  parseWordPdfType,
  wordPdfTarget,
} from "./word-export";
import { provesWordExportOptions } from "./word-export-capability";

const DOCX_HEAD = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0]);

async function convertWith(
  tool: "word-to-pdf" | "powerpoint-to-pdf" | "excel-to-pdf",
  filename: string,
  options: Record<string, unknown>,
  answer?: Uint8Array,
) {
  const targets: string[] = [];
  const pdf = answer ?? (await declaredPdfA());
  const libreoffice = createNativeLibreOfficePdfRunner(
    resolveNativeOfficeConversionConfig({}),
    {
      resolveOnPath: () => true,
      exec: async (_command, args) => {
        targets.push(args[args.indexOf("--convert-to") + 1]!);
        return { code: 0, timedOut: false };
      },
      fs: {
        mkdtemp: async () => "/tmp/x",
        writeFile: async () => {},
        readFile: async () => pdf,
        rm: async () => {},
      },
    },
  );
  const result = await createOfficeConversionProcessor({
    libreoffice,
  }).process({
    tool,
    options,
    inputs: [
      {
        fileId: "f",
        filename,
        contentType: "application/octet-stream",
        bytes: DOCX_HEAD,
      },
    ],
  });
  return { result, targets };
}

const request = (
  filename: string,
  wordPdfType: "tagged" | "pdfa-2b" | null,
  tool: "word-to-pdf" | "powerpoint-to-pdf" | "excel-to-pdf" = "word-to-pdf",
) => officeJobOptions({ tool, filename, bytes: DOCX_HEAD, wordPdfType });

describe("wordPdfTarget: LibreOffice's Writer PDF export", () => {
  const parse = (target: string) => {
    const prefix = "pdf:writer_pdf_Export:";
    expect(target.startsWith(prefix)).toBe(true);
    return JSON.parse(target.slice(prefix.length));
  };
  it("asks for tags, and for PDF/A-2 with tags", () => {
    expect(parse(wordPdfTarget("tagged"))).toEqual({
      UseTaggedPDF: { type: "boolean", value: "true" },
    });
    expect(parse(wordPdfTarget("pdfa-2b"))).toEqual({
      UseTaggedPDF: { type: "boolean", value: "true" },
      SelectPdfVersion: { type: "long", value: "2" },
    });
  });
});

describe("the chain: panel request, processor, engine, the soffice argument", () => {
  it("each choice reaches soffice, for every Word extension", async () => {
    for (const ext of ["docx", "doc"])
      for (const type of ["tagged", "pdfa-2b"] as const) {
        const options = request(`letter.${ext}`, type);
        expect(options).toEqual({ [WORD_PDF_TYPE_OPTION]: type });
        const { result, targets } = await convertWith(
          "word-to-pdf",
          `letter.${ext}`,
          options,
        );
        expect(result.ok, `${ext} ${type}`).toBe(true);
        expect(targets).toEqual([wordPdfTarget(type)]);
      }
  });

  it("positive control: Standard PDF is the request and the argument it always was", async () => {
    expect(request("letter.docx", null)).toEqual({});
    const { targets } = await convertWith("word-to-pdf", "letter.docx", {});
    expect(targets).toEqual(["pdf"]);
  });

  it("PowerPoint and Excel never send or use it", async () => {
    expect(request("deck.pptx", "tagged", "powerpoint-to-pdf")).toEqual({});
    expect(request("book.xlsx", "tagged", "excel-to-pdf")).toEqual({});
    for (const [tool, name] of [
      ["powerpoint-to-pdf", "deck.pptx"],
      ["excel-to-pdf", "book.xlsx"],
    ] as const) {
      const { targets } = await convertWith(tool, name, {
        [WORD_PDF_TYPE_OPTION]: "tagged",
      });
      expect(targets).toEqual(["pdf"]);
    }
  });

  it("an unknown value is refused, at the API and before soffice starts", async () => {
    for (const bad of ["pdfa-1a", "PDF/A", true, 2, null]) {
      expect(parseWordPdfType({ [WORD_PDF_TYPE_OPTION]: bad }).ok).toBe(false);
      const { result, targets } = await convertWith(
        "word-to-pdf",
        "letter.docx",
        { [WORD_PDF_TYPE_OPTION]: bad },
      );
      expect(result.ok, String(bad)).toBe(false);
      expect(targets).toEqual([]);
      const created = parseCreateJobRequest({
        tool: "word-to-pdf",
        inputs: ["file_aaaaaaaaaaaaaaaa"],
        options: { [WORD_PDF_TYPE_OPTION]: bad },
      });
      expect(JSON.stringify(created), String(bad)).toContain("options.pdfType");
    }
  });
});

describe("PDF/A is delivered only when the file declares it", () => {
  it("a PDF with no PDF/A declaration is refused, finally, naming the other route", async () => {
    const plain = await pdfaProofInput();
    const { result } = await convertWith(
      "word-to-pdf",
      "letter.docx",
      { [WORD_PDF_TYPE_OPTION]: "pdfa-2b" },
      plain,
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error).toMatchObject({
      code: "unprocessable_entity",
      retryable: false,
    });
    expect(result.error.message).toMatch(/PDF\/A-2b/);
    expect(result.error.message).toMatch(/PDF to PDF\/A/);
    // Control: the same bytes are a fine tagged or standard answer.
    const other = await convertWith("word-to-pdf", "letter.docx", {}, plain);
    expect(other.result.ok).toBe(true);
  });
});

describe("the choices, and the start-up proof", () => {
  it("the list starts on Standard PDF and names every parsed value", () => {
    expect(WORD_PDF_TYPES[0]!.value).toBeNull();
    for (const { value } of WORD_PDF_TYPES)
      if (value !== null)
        expect(parseWordPdfType({ [WORD_PDF_TYPE_OPTION]: value })).toEqual({
          ok: true,
          value,
        });
  });

  it("provesWordExportOptions is true for the processor and runner in this tree", async () => {
    await expect(provesWordExportOptions({})).resolves.toBe(true);
  });
});
