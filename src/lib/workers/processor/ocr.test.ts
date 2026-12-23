import { describe, expect, it } from "vitest";
import {
  OCR_MAX_INPUT_FILES,
  OCR_OUTPUT_MODES,
  buildOcrResultMeta,
  type OcrResultMeta,
} from "@/lib/jobs/ocr";
import {
  OCR_REFUSAL_KINDS,
  OCR_REFUSAL_MESSAGES,
  OcrEngineRefusal,
} from "../ocr-engine-errors";
import { OCR_SIGNED_COPY_LABEL } from "@/lib/pdf/ocr-signed-copy";
import { makeSignedPdf } from "@/tests/signed-pdf";
import { createNativeOcrRunner } from "../ocr-native";
import { createOcrProcessor, ocrProcessorMeta, type OcrRunner } from "./ocr";
import type { ProcessorInputFile } from "./types";

const scan: ProcessorInputFile = {
  fileId: "f_1234567890",
  filename: "scan.pdf",
  contentType: "application/pdf",
  bytes: new Uint8Array([1, 2, 3]),
};

/** A representative, valid OCR result-meta for a runner fake. */
function fakeMeta(over: Partial<OcrResultMeta> = {}): OcrResultMeta {
  return buildOcrResultMeta({
    engine: "ocrmypdf",
    languages: ["eng"],
    outputMode: "searchable-pdf",
    producedSearchablePdf: true,
    producedTextSidecar: false,
    pageCount: 3,
    ...over,
  });
}

describe("ocr processor — shipped state (no runner)", () => {
  const proc = createOcrProcessor();

  it("owns ocr-pdf but is honestly not ready", () => {
    expect(proc.tools).toEqual(["ocr-pdf"]);
    expect(proc.supports("ocr-pdf")).toBe(true);
    const cap = proc.capability();
    expect(cap.ready).toBe(false);
    expect(cap.detail).toMatch(/no OCR runner|OCRmyPDF|Tesseract/i);
  });

  it("validates the request, then fails honestly as not_implemented", async () => {
    const result = await proc.process({
      tool: "ocr-pdf",
      options: { languages: ["eng"], outputMode: "searchable-pdf" },
      inputs: [scan],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("not_implemented");
    expect(result.error.retryable).toBe(false);
    expect(result.error.message).toContain("OCR_BACKEND.md");
  });

  it("rejects a malformed request before the capability check", async () => {
    const result = await proc.process({
      tool: "ocr-pdf",
      options: { languages: ["klingon"] },
      inputs: [scan],
    });
    expect(result.ok).toBe(false);
    // An unknown language is a client error, surfaced even though OCR can't run.
    if (!result.ok) expect(result.error.code).toBe("unprocessable_entity");
  });

  it("refuses a tool it does not own", async () => {
    const result = await proc.process({
      tool: "compress-pdf",
      options: {},
      inputs: [scan],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("not_implemented");
  });
});

describe("ocr processor — flips on when a real runner is wired", () => {
  it("becomes ready, delegates to the runner, and attaches safe metadata", async () => {
    const runner: OcrRunner = async ({ options, inputs }) => {
      expect(inputs).toHaveLength(1);
      expect(options.languages).toEqual(["eng"]);
      return {
        artifacts: [
          {
            filename: "scan-ocr.pdf",
            contentType: "application/pdf",
            bytes: new Uint8Array([9, 9, 9]),
          },
        ],
        meta: fakeMeta({ languages: ["eng"], pageCount: 4 }),
      };
    };
    const proc = createOcrProcessor({
      engines: { ocrmypdf: true, tesseract: false },
      runner,
    });
    expect(proc.capability().ready).toBe(true);
    expect(proc.capability().detail).toMatch(/ocrmypdf/i);

    const result = await proc.process({
      tool: "ocr-pdf",
      options: { languages: ["eng"] },
      inputs: [scan],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.artifacts[0]?.filename).toBe("scan-ocr.pdf");
    // The processor surfaces the runner's bounded metadata on the success result,
    // flattened to the content-free ProcessorMeta seam.
    expect(result.meta).toMatchObject({
      engine: "ocrmypdf",
      outputMode: "searchable-pdf",
      languages: "eng",
      languageCount: 1,
      producedSearchablePdf: true,
      producedTextSidecar: false,
      pageCount: 4,
    });
    // A confidence the native backend never provides must not appear (never invented).
    expect(result.meta && "meanConfidence" in result.meta).toBe(false);

    // It ALSO surfaces the STRUCTURED result block the executor threads onto the
    // completed job record and the status API (`Job.results.ocr`) — the same facts,
    // unflattened, with the validated language array intact.
    expect(result.results?.ocr).toEqual({
      engine: "ocrmypdf",
      languages: ["eng"],
      outputMode: "searchable-pdf",
      producedSearchablePdf: true,
      producedTextSidecar: false,
      pageCount: 4,
      textCharacters: null,
      meanConfidence: null,
      lowConfidenceWordRatio: null,
      recognizedWords: null,
    });
  });

  it("stays not-ready when a runner is wired but no engine is present", () => {
    const proc = createOcrProcessor({
      engines: { ocrmypdf: false, tesseract: false },
      runner: async () => ({ artifacts: [], meta: fakeMeta() }),
    });
    expect(proc.capability().ready).toBe(false);
  });
});

describe("ocrProcessorMeta — flat, bounded, null-free flattening", () => {
  it("joins languages, drops nulls, and keeps a real confidence", () => {
    const flat = ocrProcessorMeta(
      buildOcrResultMeta({
        engine: "tesseract",
        languages: ["eng", "spa"],
        outputMode: "both",
        producedSearchablePdf: true,
        producedTextSidecar: true,
        pageCount: 2,
        textCharacters: 128,
        meanConfidence: 0.87,
      }),
    );
    expect(flat).toEqual({
      engine: "tesseract",
      outputMode: "both",
      languages: "eng+spa",
      languageCount: 2,
      producedSearchablePdf: true,
      producedTextSidecar: true,
      pageCount: 2,
      textCharacters: 128,
      meanConfidence: 0.87,
    });
    // Flat and content-free: only primitive scalars, no nested object/array.
    for (const value of Object.values(flat)) {
      expect(["string", "number", "boolean"]).toContain(typeof value);
    }
  });

  it("omits page/character counts and confidence that are null (never as null keys)", () => {
    const flat = ocrProcessorMeta(
      buildOcrResultMeta({
        engine: "ocrmypdf",
        languages: ["eng"],
        outputMode: "searchable-pdf",
        producedSearchablePdf: true,
        producedTextSidecar: false,
        pageCount: null,
        textCharacters: null,
        meanConfidence: null,
        lowConfidenceWordRatio: null,
        recognizedWords: null,
      }),
    );
    expect("pageCount" in flat).toBe(false);
    expect("textCharacters" in flat).toBe(false);
    expect("meanConfidence" in flat).toBe(false);
    expect(Object.values(flat)).not.toContain(null);
  });
});

describe("ocr processor — maps a runner failure to a typed, content-free error", () => {
  const readyDeps = (runner: OcrRunner) => ({
    engines: { ocrmypdf: true, tesseract: false },
    runner,
  });

  it("catches a runner throw and never lets process() throw or leak the message", async () => {
    const runner: OcrRunner = async () => {
      throw new Error(
        "ocrmypdf exited 2 on /tmp/pdfxyz-ocr-xyz/input.pdf: EICAR",
      );
    };
    const proc = createOcrProcessor(readyDeps(runner));
    const result = await proc.process({
      tool: "ocr-pdf",
      options: { languages: ["eng"] },
      inputs: [scan],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    // A crashed/timed-out engine is a retryable internal error (the executor bounds
    // retries) — never a fabricated success, and never the raw error text.
    //
    // Until 2026-09-27 this was the ONLY failure mapping, and this case asserted
    // it for every throw — which pinned the defect: a password-protected, signed,
    // or damaged PDF was retried three times and reported as "could not process
    // this file". It stays true of the run (a timeout, a crash, an unknown exit),
    // and the typed document refusals below now take the other branch.
    expect(result.error.code).toBe("internal_error");
    expect(result.error.retryable).toBe(true);
    const serialized = JSON.stringify(result.error);
    expect(serialized).not.toContain("/tmp/");
    expect(serialized).not.toContain("EICAR");
  });

  it("treats an empty artifact list as a failure, not a completed job", async () => {
    const proc = createOcrProcessor(
      readyDeps(async () => ({ artifacts: [], meta: fakeMeta() })),
    );
    const result = await proc.process({
      tool: "ocr-pdf",
      options: { languages: ["eng"] },
      inputs: [scan],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("internal_error");
  });
});

describe("ocr processor — a refusal that belongs to the document is final and actionable", () => {
  const readyDeps = (runner: OcrRunner) => ({
    engines: { ocrmypdf: true, tesseract: false },
    runner,
  });

  // Derived from the declared kinds: a kind added without a mapping fails here.
  for (const kind of OCR_REFUSAL_KINDS) {
    it(`maps a "${kind}" refusal to a non-retryable unprocessable_entity with its own copy`, async () => {
      const proc = createOcrProcessor(
        readyDeps(async () => {
          throw new OcrEngineRefusal(kind);
        }),
      );
      const result = await proc.process({
        tool: "ocr-pdf",
        options: { languages: ["eng"] },
        inputs: [scan],
      });
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toEqual({
        code: "unprocessable_entity",
        message: OCR_REFUSAL_MESSAGES[kind],
        retryable: false,
      });
    });
  }

  it("refuses more files than OCR_MAX_INPUT_FILES before the runner, and finally", async () => {
    let ran = false;
    const proc = createOcrProcessor(
      readyDeps(async () => {
        ran = true;
        return { artifacts: [], meta: fakeMeta() };
      }),
    );
    const result = await proc.process({
      tool: "ocr-pdf",
      options: { languages: ["eng"] },
      inputs: Array.from({ length: OCR_MAX_INPUT_FILES + 1 }, () => scan),
    });
    expect(ran).toBe(false);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("unprocessable_entity");
    expect(result.error.retryable).toBe(false);
  });

  it("the composed chain: an encrypted PDF through the REAL runner reaches the user as Unlock PDF, once", async () => {
    // Each boundary can pass alone while the path through them drops the type:
    // the runner must classify execFile's rejection, and the processor must read
    // the class it throws. This drives the production runner with an exec that
    // rejects exactly as `promisify(execFile)` does for `ocrmypdf` exit 8.
    const runner = createNativeOcrRunner(
      {
        enabled: true,
        binaries: { ocrmypdf: "ocrmypdf", tesseract: "tesseract" },
        overridden: { ocrmypdf: false, tesseract: false },
        timeoutMs: 1_000,
        maxInputBytes: 1024,
        maxOutputBytes: 1024,
      },
      {
        resolveOnPath: (bin) => bin === "ocrmypdf",
        exec: async () => {
          throw Object.assign(new Error("Command failed: ocrmypdf"), {
            code: 8,
            killed: false,
            signal: null,
            stderr: "EncryptedPdfError: Input PDF is encrypted.",
          });
        },
        fs: {
          mkdtemp: async (prefix) => `${prefix}x`,
          writeFile: async () => {},
          readFile: async () => new Uint8Array(),
          rm: async () => {},
        },
      },
    );
    const result = await createOcrProcessor(readyDeps(runner)).process({
      tool: "ocr-pdf",
      options: { languages: ["eng"] },
      inputs: [scan],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.retryable).toBe(false);
    expect(result.error.code).toBe("unprocessable_entity");
    expect(result.error.message).toMatch(/Unlock PDF/);
    expect(result.error.message).not.toContain("EncryptedPdfError");
  });
});

/**
 * A digitally signed PDF (audit ocr-pdf#8). The image's OCRmyPDF 14.0.1 does
 * not look for signatures: until 2026-12-23 it made the searchable copy and
 * the job completed, with the signature in it broken and nothing said.
 */
describe("ocr processor: a digitally signed PDF", () => {
  const run = async (
    options: Record<string, unknown>,
    bytes: Uint8Array,
    filename = "scan.pdf",
  ) => {
    let ran = 0;
    const proc = createOcrProcessor({
      engines: { ocrmypdf: true, tesseract: true },
      runner: async () => {
        ran += 1;
        return {
          artifacts: [
            {
              filename: "scan-ocr.pdf",
              contentType: "application/pdf",
              bytes: new Uint8Array([9]),
            },
          ],
          meta: fakeMeta(),
        };
      },
    });
    const result = await proc.process({
      tool: "ocr-pdf",
      options: { languages: ["eng"], ...options },
      inputs: [{ ...scan, filename, bytes }],
    });
    return { result, ran };
  };

  it("is refused before the engine starts, naming the choice", async () => {
    for (const outputMode of ["searchable-pdf", "both"]) {
      const { result, ran } = await run({ outputMode }, await makeSignedPdf());
      expect(ran).toBe(0);
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).toMatchObject({
        code: "unprocessable_entity",
        message: OCR_REFUSAL_MESSAGES.signed,
        retryable: false,
      });
      expect(result.error.message).toContain(OCR_SIGNED_COPY_LABEL);
      const text = OCR_OUTPUT_MODES.find((mode) => mode.id === "text")!;
      expect(result.error.message).toContain(`“${text.label}”`);
    }
  });

  it("runs once the person chose the copy", async () => {
    const { result, ran } = await run(
      { signedCopy: true },
      await makeSignedPdf(),
    );
    expect([result.ok, ran]).toEqual([true, 1]);
  });

  it("CONTROL: plain text output, an unsigned field and an unsigned PDF run as before", async () => {
    const signed = await makeSignedPdf();
    const unsigned = await makeSignedPdf({ placement: "unsigned-field" });
    expect((await run({ outputMode: "text" }, signed)).ran).toBe(1);
    expect((await run({}, unsigned)).ran).toBe(1);
    expect((await run({}, scan.bytes)).ran).toBe(1);
  });

  it("signedCopy is a boolean or a client error, never coerced", async () => {
    const { result, ran } = await run(
      { signedCopy: "yes" },
      await makeSignedPdf(),
    );
    expect(ran).toBe(0);
    if (!result.ok) expect(result.error.message).toContain("signedCopy");
    expect(result.ok).toBe(false);
  });
});
