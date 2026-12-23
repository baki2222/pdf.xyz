import { describe, expect, it, vi } from "vitest";
import { createPdfArchiveProcessor, pdfaOutputName } from "./pdf-archive";
import { PDF_ARCHIVE_PASSWORD_REQUIRED_CODE } from "../pdf-archive/contract";
import { OFFICE_EXPORT_ERROR_CODES } from "@/lib/jobs/office-export-results";
import {
  GhostscriptRunError,
  type GhostscriptFailureReason,
} from "../pdf-archive/engine";
import {
  createNativeGhostscriptPdfARunner,
  type GhostscriptExecResult,
} from "../pdf-archive/native";
import { resolveNativePdfArchiveConfig } from "../pdf-archive/native-config";
import { buildPdfAFixture, declaredPdfA } from "@/tests/pdfa-fixtures";
import { PDFDocument } from "pdf-lib";

const PDF = new TextEncoder().encode(
  "%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n",
);

function input(tool = "pdf-to-pdfa") {
  return {
    tool,
    options: {},
    inputs: [
      {
        fileId: "file_1",
        filename: "report.final.pdf",
        contentType: "application/pdf",
        bytes: PDF,
      },
    ],
  };
}

describe("pdf-archive processor", () => {
  it("registers pdf-to-pdfa and reports readiness from Ghostscript", () => {
    const processor = createPdfArchiveProcessor({
      ghostscript: { convertToPdfA: vi.fn() },
    });
    expect(processor.tools).toEqual(["pdf-to-pdfa"]);
    expect(processor.supports("pdf-to-pdfa")).toBe(true);
    expect(processor.capability()).toMatchObject({
      id: "pdf-archive",
      ready: true,
    });
  });

  it("fails honestly without Ghostscript", async () => {
    const result = await createPdfArchiveProcessor({}).process(input());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("not_implemented");
  });

  it("converts one PDF and names output safely", async () => {
    // The engine's output must DECLARE PDF/A-2b now; a bare `%PDF-` stub is
    // refused (see "not_pdfa" in engine.test.ts), as it should always have been.
    const output = await declaredPdfA();
    const processor = createPdfArchiveProcessor({
      ghostscript: {
        convertToPdfA: vi.fn(async () => ({ bytes: output, notes: [] })),
      },
    });
    const result = await processor.process(input());
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.artifacts[0]?.filename).toBe("report.final-pdfa.pdf");
      expect(result.meta).toMatchObject({
        engine: "ghostscript",
        standard: "PDF/A-2b",
      });
    }
  });

  it("requires exactly one PDF input", async () => {
    const result = await createPdfArchiveProcessor({
      ghostscript: { convertToPdfA: vi.fn() },
    }).process({
      tool: "pdf-to-pdfa",
      options: {},
      inputs: [],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("unprocessable_entity");
  });

  it("builds deterministic output names", () => {
    expect(pdfaOutputName("very.long.name.pdf")).toBe(
      "very.long.name-pdfa.pdf",
    );
  });
});

describe("retryable means the SAME BYTES might succeed", () => {
  // WAS: every `failed` run mapped to `retryable: true`. The executor then ran
  // the job up to three times (2 s, 8 s back-off) on the single serial worker:
  // an open-password PDF failed identically three times and ended in "could not
  // process this file"; a file that hit the 120 s Ghostscript timeout held the
  // worker for ~6 minutes, stalling every other tool for every user.
  function throwing(reason: GhostscriptFailureReason) {
    return createPdfArchiveProcessor({
      ghostscript: {
        convertToPdfA: vi.fn(async () => {
          throw new GhostscriptRunError(reason, "x");
        }),
      },
    });
  }

  it.each([
    ["engine_exit", false],
    ["timeout", false],
    ["bad_output", false],
    ["password_required", false],
    // POSITIVE CONTROL: a failure that is about the worker, not the file, is
    // still retried. Without these the table could pass by making nothing
    // retryable at all.
    ["io", true],
    ["spawn", true],
  ] as const)("%s → retryable %s", async (reason, retryable) => {
    const result = await throwing(reason).process(input());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.retryable).toBe(retryable);
  });

  it("an open-password PDF gets its own code, so the panel can point at Unlock PDF", async () => {
    const result = await throwing("password_required").process(input());
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe(PDF_ARCHIVE_PASSWORD_REQUIRED_CODE);
    expect(result.error.message).toMatch(/Unlock PDF/);
  });

  it("a cut-off PDF gets the code that links Repair PDF, final; a non-PDF does not", async () => {
    const convertToPdfA = vi.fn();
    const processor = createPdfArchiveProcessor({
      ghostscript: { convertToPdfA },
    });
    const base = input();
    const send = (bytes: Uint8Array) =>
      processor.process({
        ...base,
        inputs: [{ ...base.inputs[0]!, bytes }],
      });
    const cut = await send(PDF.slice(0, -7));
    expect(cut.ok).toBe(false);
    if (!cut.ok)
      expect(cut.error).toMatchObject({
        code: OFFICE_EXPORT_ERROR_CODES.unreadable,
        retryable: false,
      });
    const other = await send(new TextEncoder().encode("not a pdf at all"));
    expect(other.ok).toBe(false);
    if (!other.ok) expect(other.error.code).toBe("unprocessable_entity");
    expect(convertToPdfA).not.toHaveBeenCalled();
  });

  it("an output that does not declare PDF/A is refused, and not retried", async () => {
    const processor = createPdfArchiveProcessor({
      ghostscript: {
        convertToPdfA: vi.fn(async () => ({ bytes: PDF, notes: [] })),
      },
    });
    const result = await processor.process(input());
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.retryable).toBe(false);
  });
});

describe("COMPOSED: the real native runner, through the engine, to the job error", () => {
  // The typed reason is born in native.ts, carried by engine.ts, and decided on
  // here. Each hop has its own test; this one runs the chain, with only the
  // process and filesystem stubbed.
  const config = resolveNativePdfArchiveConfig({});

  function processorWhoseExecReturns(
    gs: GhostscriptExecResult,
    qpdf: GhostscriptExecResult = { code: 2, timedOut: false },
  ) {
    const exec = vi.fn(async (command: string) =>
      command === config.qpdfBinary ? qpdf : gs,
    );
    const ghostscript = createNativeGhostscriptPdfARunner(config, {
      resolveOnPath: () => true,
      fileExists: () => true,
      exec,
      fs: {
        mkdtemp: vi.fn(async () => "/tmp/pdfxyz-pdfa-1"),
        writeFile: vi.fn(async () => {}),
        readFile: vi.fn(async () => PDF),
        rm: vi.fn(async () => {}),
      },
    });
    return createPdfArchiveProcessor({ ghostscript });
  }

  it("Ghostscript exit 1 → failed, NOT retryable", async () => {
    const result = await processorWhoseExecReturns({
      code: 1,
      timedOut: false,
    }).process(input());
    expect(result).toMatchObject({
      ok: false,
      error: { code: "internal_error", retryable: false },
    });
  });

  it("Ghostscript timed out → failed, NOT retryable", async () => {
    const result = await processorWhoseExecReturns({
      code: -1,
      timedOut: true,
    }).process(input());
    expect(result).toMatchObject({ ok: false, error: { retryable: false } });
    if (!result.ok) expect(result.error.message).toMatch(/ran out of time/);
  });

  it("Ghostscript exit 1 on an open-password PDF → password_required", async () => {
    const result = await processorWhoseExecReturns(
      { code: 1, timedOut: false },
      { code: 0, timedOut: false },
    ).process(input());
    expect(result).toMatchObject({
      ok: false,
      error: { code: PDF_ARCHIVE_PASSWORD_REQUIRED_CODE, retryable: false },
    });
  });

  it("POSITIVE CONTROL: Ghostscript never started → retryable", async () => {
    const result = await processorWhoseExecReturns({
      code: -1,
      timedOut: false,
      spawnError: "EAGAIN",
    }).process(input());
    expect(result).toMatchObject({ ok: false, error: { retryable: true } });
  });
});

/**
 * PDF to PDF/A's level picker (audit pdf-to-pdfa#1, 2026-11-08), through
 * the composed chain: the job's `level` option, the processor, the engine,
 * the native runner and the argv Ghostscript is given, then the marker
 * check on what comes back. Each hop is where a level could be dropped and
 * PDF/A-2b quietly shipped under another name.
 */
describe("the PDF/A level reaches Ghostscript and the output check", () => {
  async function run(options: Record<string, unknown>, declaredPart: string) {
    const output = await buildPdfAFixture({ xmp: { part: declaredPart } });
    const exec = vi.fn(
      async (command: string): Promise<GhostscriptExecResult> =>
        // qpdf's --requires-password: 2 = not encrypted.
        command === "qpdf"
          ? { code: 2, timedOut: false }
          : { code: 0, timedOut: false, diagnostics: "" },
    );
    const ghostscript = createNativeGhostscriptPdfARunner(
      { ...resolveNativePdfArchiveConfig({}), tmpDir: "/tmp" },
      {
        resolveOnPath: () => true,
        fileExists: () => true,
        exec,
        fs: {
          mkdtemp: vi.fn(async () => "/tmp/pdfxyz-pdfa-1"),
          writeFile: vi.fn(async () => {}),
          readFile: vi.fn(async () => output),
          rm: vi.fn(async () => {}),
        },
      },
    );
    const result = await createPdfArchiveProcessor({ ghostscript }).process({
      ...input(),
      options,
    });
    const gs = exec.mock.calls.find(([command]) => command !== "qpdf") as
      [string, string[]] | undefined;
    return { result, argv: gs?.[1] ?? null };
  }

  for (const [id, part] of [
    ["1b", "1"],
    ["2b", "2"],
    ["3b", "3"],
  ] as const) {
    it(`PDF/A-${id}: -dPDFA=${part} in the argv, and an output declaring part ${part} ships`, async () => {
      const { result, argv } = await run({ level: id }, part);
      expect(argv).toContain(`-dPDFA=${part}`);
      expect(argv!.filter((a) => a.startsWith("-dPDFA="))).toHaveLength(1);
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.meta?.standard).toBe(`PDF/A-${id}`);
    });
  }

  it("PDF/A-1b pins PDF 1.4, the version PDF/A-1 is built on; the others do not", async () => {
    expect((await run({ level: "1b" }, "1")).argv).toContain(
      "-dCompatibilityLevel=1.4",
    );
    for (const id of ["2b", "3b"])
      expect(
        (await run({ level: id }, id[0]!)).argv!.some((a) =>
          a.startsWith("-dCompatibilityLevel"),
        ),
      ).toBe(false);
  });

  it("an output that declares a different part than the one asked for is refused", async () => {
    const { result } = await run({ level: "1b" }, "2");
    expect(result).toMatchObject({
      ok: false,
      error: { code: "internal_error", retryable: false },
    });
  });

  it("CONTROL: no level is PDF/A-2b, exactly the job as it ran before", async () => {
    const { result, argv } = await run({}, "2");
    expect(argv).toContain("-dPDFA=2");
    expect(result.ok).toBe(true);
  });

  it("a level that is not offered is refused before Ghostscript runs", async () => {
    for (const level of ["2a", "2u", 2, "PDF/A-1b"]) {
      const { result, argv } = await run({ level }, "2");
      expect(argv).toBeNull();
      expect(result).toMatchObject({
        ok: false,
        error: { code: "unprocessable_entity", retryable: false },
      });
    }
  });
});

/**
 * The original's title, author, subject and keywords reach Ghostscript's
 * PDF/A prefix (audit pdf-to-pdfa#3, 2026-11-08), through the composed
 * chain: a real PDF's Info dictionary, the processor, the engine, the native
 * runner, and the prefix file it writes for Ghostscript to run first. The
 * prefix is read back as written, byte for byte.
 */
describe("the original's document properties reach the PDF/A prefix", () => {
  async function prefixFor(input: Uint8Array): Promise<string> {
    const output = await declaredPdfA();
    const written = new Map<string, Uint8Array>();
    const ghostscript = createNativeGhostscriptPdfARunner(
      { ...resolveNativePdfArchiveConfig({}), tmpDir: "/tmp" },
      {
        resolveOnPath: () => true,
        fileExists: () => true,
        exec: vi.fn(async (command: string): Promise<GhostscriptExecResult> =>
          command === "qpdf"
            ? { code: 2, timedOut: false }
            : { code: 0, timedOut: false, diagnostics: "" },
        ),
        fs: {
          mkdtemp: vi.fn(async () => "/tmp/pdfxyz-pdfa-1"),
          writeFile: vi.fn(async (file: string, data: Uint8Array) => {
            written.set(file, data);
          }),
          readFile: vi.fn(async () => output),
          rm: vi.fn(async () => {}),
        },
      },
    );
    const result = await createPdfArchiveProcessor({ ghostscript }).process({
      ...input_(input),
    });
    expect(result.ok).toBe(true);
    const def = [...written].find(([file]) => file.endsWith(".ps"));
    expect(def, "the prefix file was written").toBeDefined();
    return new TextDecoder("latin1").decode(def![1]);
  }

  function input_(bytes: Uint8Array) {
    return { ...input(), inputs: [{ ...input().inputs[0]!, bytes }] };
  }

  async function pdfWith(set: (doc: PDFDocument) => void) {
    const doc = await PDFDocument.create();
    doc.addPage();
    set(doc);
    return doc.save();
  }

  it("writes Title, Author, Subject and Keywords as one /DOCINFO pdfmark", async () => {
    const prefix = await prefixFor(
      await pdfWith((doc) => {
        doc.setTitle("Annual report 2025");
        doc.setAuthor("Zoe Muller");
        doc.setSubject("Board pack");
        doc.setKeywords(["minutes", "finance"]);
        doc.setProducer("Some Producer 1.0");
      }),
    );
    expect(prefix).toContain(
      "[/Title (Annual report 2025) /Author (Zoe Muller) /Subject (Board pack) /Keywords (minutes finance) /DOCINFO pdfmark",
    );
    // The producer is Ghostscript's to set; it is not carried.
    expect(prefix).not.toContain("Some Producer");
    // After the OutputIntent recipe, so the prefix still opens with it.
    expect(prefix.indexOf("/DOCINFO")).toBeGreaterThan(
      prefix.indexOf("/OutputIntents"),
    );
  });

  /*
   * INVERTED 2026-11-08. This test pinned that "Annual report (2025)" and
   * "Zoë Müller" reached the prefix as `(Annual report \(2025\))` and
   * `(Zo\353 M\374ller)`. They did, and the production image's gs 10.00.0
   * then dropped both from the output's Info and XMP (docinfo.ts has the
   * measurement). A value Ghostscript drops is no longer written at all.
   */
  it("a bracket or an accented letter is not carried: Ghostscript drops it", async () => {
    const prefix = await prefixFor(
      await pdfWith((doc) => {
        doc.setTitle("Annual report (2025)");
        doc.setAuthor("Zoë Müller");
        doc.setSubject("Board pack");
      }),
    );
    expect(prefix).toContain("[/Subject (Board pack) /DOCINFO pdfmark");
    expect(prefix).not.toContain("/Title");
    expect(prefix).not.toContain("/Author");
  });

  it("a field it cannot write faithfully is left out, not rewritten", async () => {
    const prefix = await prefixFor(
      await pdfWith((doc) => {
        doc.setTitle("年次報告");
        doc.setAuthor("Ana “Ann” Lee");
        doc.setSubject("Plain subject");
      }),
    );
    expect(prefix).toContain("[/Subject (Plain subject) /DOCINFO pdfmark");
    expect(prefix).not.toContain("/Title");
    expect(prefix).not.toContain("/Author");
  });

  it("CONTROL: a PDF with no such fields gets the prefix exactly as before", async () => {
    const prefix = await prefixFor(await pdfWith(() => {}));
    expect(prefix).not.toContain("DOCINFO");
  });
});
