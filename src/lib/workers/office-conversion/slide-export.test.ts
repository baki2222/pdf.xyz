// @vitest-environment node
/**
 * Audit wave 2 powerpoint-to-pdf#3 (2026-11-29): Include speaker notes and
 * Include hidden slides.
 *
 * Until now the engine ran `--convert-to pdf` with no filter options, and
 * the page said there was no option for notes. The two choices now travel
 * from the panel's request (`officeJobOptions`) through the processor's
 * validation and the engine to the argument soffice is started with — the
 * COMPOSED chain, read at the point where LibreOffice receives it (a
 * recording soffice: no office suite runs here). What LibreOffice then
 * prints is the in-image proof's (`pnpm worker:office-input-proof`).
 */
import { describe, expect, it } from "vitest";
import { officeJobOptions } from "../office-conversion-client";
import { createOfficeConversionProcessor } from "../processor/office-conversion";
import { createNativeLibreOfficePdfRunner } from "./native";
import { resolveNativeOfficeConversionConfig } from "./native-config";
import { sheetSetupProbeRecorder } from "./sheet-setup-capability";
import {
  INCLUDE_HIDDEN_SLIDES_OPTION,
  INCLUDE_NOTES_HINT,
  INCLUDE_NOTES_OPTION,
  impressPdfTarget,
  parseSlideExport,
} from "./slide-export";
import { provesPptExportOptions } from "./slide-export-capability";

const PPTX_HEAD = new Uint8Array([
  0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0,
]);

/** A job through the real processor and runner; soffice records. */
async function convertWith(
  tool: "powerpoint-to-pdf" | "word-to-pdf",
  filename: string,
  options: Record<string, unknown>,
) {
  const recorder = sheetSetupProbeRecorder(new Uint8Array());
  const config = resolveNativeOfficeConversionConfig({});
  const libreoffice = createNativeLibreOfficePdfRunner(config, {
    exec: recorder.exec,
    fs: recorder.fs,
    resolveOnPath: () => true,
    fileExists: () => true,
  });
  const processor = createOfficeConversionProcessor({ libreoffice });
  const result = await processor.process({
    jobId: "job-1",
    tool,
    inputs: [
      { filename, contentType: "application/octet-stream", bytes: PPTX_HEAD },
    ],
    options,
  } as never);
  const targets = recorder.calls.map((a) => a[a.indexOf("--convert-to") + 1]);
  return { result, targets };
}

describe("parseSlideExport", () => {
  it("absent is off; booleans are read as they are", () => {
    expect(parseSlideExport({})).toEqual({
      ok: true,
      value: { notes: false, hidden: false },
    });
    expect(
      parseSlideExport({
        [INCLUDE_NOTES_OPTION]: true,
        [INCLUDE_HIDDEN_SLIDES_OPTION]: false,
      }),
    ).toEqual({ ok: true, value: { notes: true, hidden: false } });
  });

  it("anything but a boolean is refused, never coerced", () => {
    for (const bad of ["true", "false", 1, null, {}]) {
      const notes = parseSlideExport({ [INCLUDE_NOTES_OPTION]: bad });
      const hidden = parseSlideExport({ [INCLUDE_HIDDEN_SLIDES_OPTION]: bad });
      expect(notes.ok, String(bad)).toBe(false);
      expect(hidden.ok, String(bad)).toBe(false);
    }
  });
});

describe("impressPdfTarget: LibreOffice's Impress PDF export, with exactly the asked-for options", () => {
  it("names each option LibreOffice reads, and only those asked for", () => {
    const parse = (t: string) => {
      const prefix = "pdf:impress_pdf_Export:";
      expect(t.startsWith(prefix)).toBe(true);
      return JSON.parse(t.slice(prefix.length));
    };
    expect(parse(impressPdfTarget({ notes: true, hidden: true }))).toEqual({
      ExportNotesPages: { type: "boolean", value: "true" },
      ExportHiddenSlides: { type: "boolean", value: "true" },
    });
    expect(parse(impressPdfTarget({ notes: true, hidden: false }))).toEqual({
      ExportNotesPages: { type: "boolean", value: "true" },
    });
    expect(parse(impressPdfTarget({ notes: false, hidden: true }))).toEqual({
      ExportHiddenSlides: { type: "boolean", value: "true" },
    });
  });
});

describe("the chain: panel request → processor → engine → the soffice argument", () => {
  it("both ticked: one start, with the Impress export and both options", async () => {
    const options = officeJobOptions({
      tool: "powerpoint-to-pdf",
      filename: "deck.pptx",
      bytes: PPTX_HEAD,
      slides: { notes: true, hidden: true },
    });
    expect(options).toEqual({
      [INCLUDE_NOTES_OPTION]: true,
      [INCLUDE_HIDDEN_SLIDES_OPTION]: true,
    });
    const { result, targets } = await convertWith(
      "powerpoint-to-pdf",
      "deck.pptx",
      options,
    );
    expect(result.ok).toBe(true);
    expect(targets).toEqual([impressPdfTarget({ notes: true, hidden: true })]);
  });

  it("one ticked: only that option reaches soffice", async () => {
    const options = officeJobOptions({
      tool: "powerpoint-to-pdf",
      filename: "deck.ppsx",
      bytes: PPTX_HEAD,
      slides: { notes: false, hidden: true },
    });
    const { targets } = await convertWith(
      "powerpoint-to-pdf",
      "deck.ppsx",
      options,
    );
    expect(targets).toEqual([impressPdfTarget({ notes: false, hidden: true })]);
  });

  it("positive control: none ticked is the request and the argument it always was", async () => {
    const options = officeJobOptions({
      tool: "powerpoint-to-pdf",
      filename: "deck.pptx",
      bytes: PPTX_HEAD,
      slides: { notes: false, hidden: false },
    });
    expect(options).toEqual({});
    const { targets } = await convertWith(
      "powerpoint-to-pdf",
      "deck.pptx",
      options,
    );
    expect(targets).toEqual(["pdf"]);
  });

  it("a malformed value is refused before soffice starts", async () => {
    const { result, targets } = await convertWith(
      "powerpoint-to-pdf",
      "deck.pptx",
      {
        [INCLUDE_NOTES_OPTION]: "yes",
      },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe("unprocessable_entity");
    expect(targets).toEqual([]);
  });

  it("another Office tool never sends or uses the keys", async () => {
    expect(
      officeJobOptions({
        tool: "word-to-pdf",
        filename: "letter.docx",
        bytes: PPTX_HEAD,
        slides: { notes: true, hidden: true },
      }),
    ).toEqual({});
    const { targets } = await convertWith("word-to-pdf", "letter.docx", {
      [INCLUDE_NOTES_OPTION]: true,
    });
    expect(targets).toEqual(["pdf"]);
  });
});

describe("provesPptExportOptions (heartbeat pptExportOptions)", () => {
  it("is true for the processor and runner in this tree", async () => {
    await expect(provesPptExportOptions({})).resolves.toBe(true);
  });
});

describe("where the notes pages go, in every sentence that promises them (review of powerpoint-to-pdf#3, 2026-11-29)", () => {
  // LibreOffice's ExportNotesPages prints every slide first and then a
  // notes page for each; the in-image proof holds the first notes page to
  // the page after the last slide (`slideExportProofCases`). Until this
  // review the hint, the FAQ and two guides said "a notes page for each
  // slide: the slide with its speaker notes under it", which reads as one
  // beside the other.
  it("the hint, the page and the guides say the notes pages come after all the slides", async () => {
    const content = (await import("@/lib/tools/content/powerpoint-to-pdf"))
      .default;
    const { guides } = await import("@/lib/guides/catalog");
    const sentences = [
      INCLUDE_NOTES_HINT,
      ...JSON.stringify([content, guides])
        .split(/(?<=[.!?])\s+/)
        .filter((s) => /\bnotes pages?\b/i.test(s) && /speaker notes/i.test(s)),
    ];
    // Health: the hint, the FAQ and the two guide sentences at least.
    expect(sentences.length).toBeGreaterThanOrEqual(4);
    for (const s of sentences) expect(s).toMatch(/\bafter all the slides\b/i);
  }, 30_000);
});
