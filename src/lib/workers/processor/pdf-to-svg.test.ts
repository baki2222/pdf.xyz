// @vitest-environment node
/**
 * The job around PDF to SVG's engine: the name of the file, the record, and
 * the code of every refusal, through the registry a job is routed by.
 */
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { OFFICE_EXPORT_ERROR_CODES } from "@/lib/jobs/office-export-results";
import { encryptPdf } from "@/tests/encrypted-pdf";
import { mutoolProofDeps } from "@/tests/svg-proof-page";
import type { PdfToSvgDeps, PdfToSvgFailure } from "../pdf-to-svg/engine";
import { svgProofPdf } from "../pdf-to-svg/proof";
import { createProcessorRegistry } from "./index";

async function job(
  options: Record<string, unknown> = {},
  {
    pages = 1,
    deps = mutoolProofDeps(),
    filename = "plan v2.pdf",
    bytes,
  }: {
    pages?: number;
    deps?: PdfToSvgDeps;
    filename?: string;
    bytes?: Uint8Array;
  } = {},
) {
  return createProcessorRegistry({ pdfToSvg: deps })
    .resolve("pdf-to-svg")!
    .process({
      tool: "pdf-to-svg",
      options,
      inputs: [
        {
          fileId: "f",
          filename,
          contentType: "application/pdf",
          bytes: bytes ?? (await svgProofPdf(pages)),
        },
      ],
    });
}
const refusal = async (...args: Parameters<typeof job>) => {
  const result = await job(...args);
  if (result.ok) throw new Error("delivered");
  return result.error;
};

describe("what a job gives", () => {
  it("one page: a file named after the PDF", async () => {
    const result = await job();
    if (!result.ok) throw new Error(result.error.message);
    expect(result.artifacts).toMatchObject([
      { filename: "plan v2.svg", contentType: "image/svg+xml" },
    ]);
    expect(result.results).toEqual({
      svg: {
        pageCount: 1,
        letters: "shapes",
        made: [1],
        pictureOnly: [],
        leftOut: { tooLarge: [], unreadable: [], notReached: [] },
      },
    });
  });

  it("one page of many: its number is in the name", async () => {
    const result = await job({ pages: "2" }, { pages: 3 });
    expect(result.ok && result.artifacts[0]!.filename).toBe(
      "plan v2-page-2.svg",
    );
  });

  it("many pages: a ZIP with a file for each", async () => {
    const result = await job({ pages: "1,3" }, { pages: 3 });
    if (!result.ok) throw new Error(result.error.message);
    const [zip] = result.artifacts;
    expect(zip).toMatchObject({
      filename: "plan v2-svg.zip",
      contentType: "application/zip",
    });
    expect(Object.keys((await JSZip.loadAsync(zip!.bytes)).files)).toEqual([
      "plan v2-page-1.svg",
      "plan v2-page-3.svg",
    ]);
    expect(result.results?.svg?.made).toEqual([1, 3]);
  });

  it("a name that is a path, or markup, is only a name", async () => {
    const result = await job({}, { filename: "../../etc/<img src=x>.pdf" });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.artifacts[0]!.filename).not.toMatch(/[/\\<>]/);
  });
});

describe("what a job is refused with", () => {
  it.each([
    ["unsupported", "not_implemented", false],
    ["too_large", "payload_too_large", false],
    ["password_protected", OFFICE_EXPORT_ERROR_CODES.passwordProtected, false],
    ["unreadable", OFFICE_EXPORT_ERROR_CODES.unreadable, false],
    ["bad_pages", "unprocessable_entity", false],
    ["no_page", "unprocessable_entity", false],
    ["timeout", "unprocessable_entity", false],
    ["out_of_memory", "unprocessable_entity", false],
    ["failed", "internal_error", true],
  ] satisfies [PdfToSvgFailure["kind"], string, boolean][])(
    "%s: %s",
    async (kind, code, retryable) => {
      const error = await refusal(
        {},
        {
          deps: {
            open: mutoolProofDeps().open!,
            isolated: async () => ({ ok: false, kind, message: "Said." }),
          },
        },
      );
      expect(error).toMatchObject({ code, retryable });
      expect(error.message).toMatch(/^Said\./);
    },
  );

  it("options that are not PDF to SVG's, before the file is read", async () => {
    const error = await refusal(
      { pages: "$(x)" },
      { bytes: new Uint8Array([1]) },
    );
    expect(error).toMatchObject({ code: "invalid_request", retryable: false });
  });

  it("a page the PDF does not have, in the page field's own words", async () => {
    expect((await refusal({ pages: "9" }, { pages: 2 })).message).toMatch(
      /This PDF has 2 pages/,
    );
  });

  it("two files, before either is read", async () => {
    const file = {
      fileId: "f",
      filename: "a.pdf",
      contentType: "application/pdf",
      bytes: await svgProofPdf(),
    };
    const result = await createProcessorRegistry({
      pdfToSvg: mutoolProofDeps(),
    })
      .resolve("pdf-to-svg")!
      .process({ tool: "pdf-to-svg", options: {}, inputs: [file, file] });
    expect(!result.ok && result.error.message).toBe(
      "PDF to SVG accepts exactly one PDF input.",
    );
  });

  it("a locked PDF without its password", async () => {
    const bytes = await encryptPdf(await svgProofPdf(), {
      userPassword: "a",
      ownerPassword: "b",
      cipher: "aes-256",
    });
    expect((await refusal({}, { bytes })).code).toBe(
      OFFICE_EXPORT_ERROR_CODES.passwordProtected,
    );
  });

  it("a worker without mutool is not ready, and says so", async () => {
    const processor = createProcessorRegistry({ pdfToSvg: {} }).resolve(
      "pdf-to-svg",
    )!;
    expect(processor.capability().ready).toBe(false);
    expect((await refusal({}, { deps: {} })).code).toBe("not_implemented");
  });
});
