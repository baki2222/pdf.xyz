// @vitest-environment node
/**
 * Audit wave 2 powerpoint-to-pdf#2 (2026-11-29): PowerPoint Show and
 * template files (.ppsx, .pps, .potx, .pot) convert like a normal deck.
 *
 * They are refused today before a byte is uploaded: the catalogue's accept
 * row, the format tables and the engine's extension list all stop at .pptx,
 * .ppt and .odp, although LibreOffice opens all of them with the same
 * Impress import. This file holds every place that decides "is this a file
 * PowerPoint to PDF takes?" to the same answer for the four new kinds —
 * the picker's format reader (`formatOf`), the byte sniffer, the upload
 * intake, the per-tool validator, the catalogue row and the engine — and
 * runs each through the engine to the runner, by its own extension.
 */
import { describe, expect, it } from "vitest";
import { formatOf } from "@/lib/intent/formats";
import { sniffFormat } from "@/lib/intent/sniff";
import {
  EXTENSIONS_BY_FORMAT,
  MIME_BY_FORMAT,
} from "@/lib/jobs/mime-by-format";
import { classifyDeclaredType } from "@/lib/uploads/intake/families";
import { getToolBySlug } from "@/lib/tools";
import {
  OFFICE_INPUT_EXTENSIONS,
  POWERPOINT_TO_PDF_TOOL,
  runOfficeToPdf,
  type LibreOfficePdfRunner,
} from "./engine";
import {
  provesPptShowAndTemplateInputs,
  SLIDE_INPUT_PROBE_FILES,
} from "./slide-inputs-capability";
import {
  PPTX_MAIN_TYPES,
  retagPptx,
  slideExportProofCases,
  slidePdfVerdict,
} from "./slide-inputs-proof";
import { SLIDE_DECK_WORDS, slideDeckOdp } from "@/tests/office-input-fixtures";

const NEW = [
  { ext: "ppsx", format: "PPSX", zip: true },
  { ext: "potx", format: "POTX", zip: true },
  { ext: "pps", format: "PPS", zip: false },
  { ext: "pot", format: "POT", zip: false },
] as const;

const PDF = new TextEncoder().encode(
  "%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n",
);
/** A local-file ZIP header for "[Content_Types].xml". */
const ZIP_HEAD = new Uint8Array([
  0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0,
]);
const OLE_HEAD = new Uint8Array([
  0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0, 0, 0,
]);

describe("PowerPoint Show and template files are PowerPoint to PDF's input everywhere", () => {
  it("the picker's format reader names each by its extension", () => {
    for (const { ext, format } of NEW)
      expect(formatOf({ name: `deck.${ext}` }).format, ext).toBe(format);
  });

  it("the byte sniffer keeps the name's word for an Office ZIP or OLE file", () => {
    for (const { ext, format, zip } of NEW)
      expect(sniffFormat(zip ? ZIP_HEAD : OLE_HEAD, `deck.${ext}`), ext).toBe(
        format,
      );
  });

  it("the format tables, the intake and the catalogue row agree", () => {
    const accept = getToolBySlug("powerpoint-to-pdf")!.accept;
    for (const { ext, format } of NEW) {
      expect(accept, format).toContain(format);
      expect(EXTENSIONS_BY_FORMAT[format], format).toEqual([ext]);
      const mimes = MIME_BY_FORMAT[format]!;
      expect(mimes.length, format).toBeGreaterThan(0);
      // The declared type and the extension land in the same intake family.
      expect(classifyDeclaredType(`deck.${ext}`, mimes[0]), format).toEqual({
        ok: true,
        family: "presentation",
      });
    }
  });

  it("the engine takes each, and hands LibreOffice the file under its own extension", async () => {
    for (const { ext, zip } of NEW) {
      expect(OFFICE_INPUT_EXTENSIONS[POWERPOINT_TO_PDF_TOOL], ext).toContain(
        ext,
      );
      const names: string[] = [];
      const libreoffice: LibreOfficePdfRunner = {
        convertToPdf: async (_input, filename) => {
          names.push(filename);
          return PDF;
        },
      };
      const run = await runOfficeToPdf(
        POWERPOINT_TO_PDF_TOOL,
        zip ? ZIP_HEAD : OLE_HEAD,
        `Quarterly review.${ext}`,
        { libreoffice },
      );
      expect(run.ok, ext).toBe(true);
      expect(names, ext).toEqual([`Quarterly review.${ext}`]);
    }
  });
});

describe("provesPptShowAndTemplateInputs (heartbeat pptShowAndTemplateInputs)", () => {
  it("the probe sends exactly the four new kinds", () => {
    expect(
      SLIDE_INPUT_PROBE_FILES.map((f) => f.split(".").pop()).sort(),
    ).toEqual(NEW.map((n) => n.ext).sort());
  });

  it("is true for the engine and registry in this tree", async () => {
    await expect(provesPptShowAndTemplateInputs({})).resolves.toBe(true);
  });
});

describe("the in-image proof's pieces (no LibreOffice here)", () => {
  it("retagPptx swaps the main part's type and keeps every other part", async () => {
    const JSZip = (await import("jszip")).default;
    const zip = new JSZip();
    zip.file(
      "[Content_Types].xml",
      `<Types><Override PartName="/ppt/presentation.xml" ContentType="${PPTX_MAIN_TYPES.presentation}"/></Types>`,
    );
    zip.file("ppt/presentation.xml", "<p:presentation/>");
    const pptx = await zip.generateAsync({ type: "uint8array" });
    for (const kind of ["slideshow", "template"] as const) {
      const out = await JSZip.loadAsync(await retagPptx(pptx, kind));
      const types = await out.file("[Content_Types].xml")!.async("string");
      expect(types).toContain(PPTX_MAIN_TYPES[kind]);
      expect(types).not.toContain(PPTX_MAIN_TYPES.presentation);
      expect(await out.file("ppt/presentation.xml")!.async("string")).toBe(
        "<p:presentation/>",
      );
    }
    // positive control: a package that is not a .pptx is refused
    const other = new JSZip();
    other.file("[Content_Types].xml", "<Types/>");
    await expect(
      retagPptx(await other.generateAsync({ type: "uint8array" }), "slideshow"),
    ).rejects.toThrow(/not a \.pptx/);
  });

  it("slideDeckOdp: three slides, the second hidden, a note on the first, each word once", async () => {
    const JSZip = (await import("jszip")).default;
    const odp = await slideDeckOdp();
    expect(sniffFormat(odp.subarray(0, 4096))).toBe("ODP");
    const content = await (
      await JSZip.loadAsync(odp)
    )
      .file("content.xml")!
      .async("string");
    const pages = [...content.matchAll(/<draw:page\b[^>]*>/g)].map((m) => m[0]);
    expect(pages).toHaveLength(SLIDE_DECK_WORDS.slides.length);
    expect(pages.map((p) => p.includes('draw:style-name="dpHidden"'))).toEqual(
      SLIDE_DECK_WORDS.slides.map((_, i) => i === SLIDE_DECK_WORDS.hidden),
    );
    expect(content).toContain('presentation:visibility="hidden"');
    for (const word of [...SLIDE_DECK_WORDS.slides, SLIDE_DECK_WORDS.note])
      expect(content.split(word).length - 1, word).toBe(1);
  });

  it("slidePdfVerdict passes the right PDF and names each way it can fail", () => {
    const want = { pages: 2, words: ["A", "C"], absent: ["B"] };
    expect(slidePdfVerdict(["A", "C"], want).ok).toBe(true);
    expect(slidePdfVerdict(["A", "B", "C"], want).ok).toBe(false);
    expect(slidePdfVerdict(["A", "B"], want).detail).toMatch(/missing/);
    expect(slidePdfVerdict(["A", "CB"], want).detail).toMatch(
      /should not print/,
    );
  });
});

describe("the in-image proof of the notes and hidden-slide boxes (review of powerpoint-to-pdf#3, 2026-11-29)", () => {
  // Findings 3 and 8: the proof counted pages and words only, so a PDF
  // that put each notes page beside its slide and one that put them all
  // after the slides passed alike, and it ran on the .odp only, never on a
  // PowerPoint container. The cases now say WHERE the first notes page is
  // and include a .pptx.
  const cases = slideExportProofCases(SLIDE_DECK_WORDS);
  const all = SLIDE_DECK_WORDS.slides;
  const visible = all.filter((_, i) => i !== SLIDE_DECK_WORDS.hidden);

  it("every case with notes expects the first notes page right after the last printed slide", () => {
    const withNotes = cases.filter((c) => c.slides.notes);
    // Health: the corpus holds notes cases at all, in both containers.
    expect(withNotes.length).toBeGreaterThanOrEqual(3);
    for (const c of withNotes) {
      const printed = c.slides.hidden ? all.length : visible.length;
      expect(c.expected.pages, c.label).toBe(printed * 2);
      expect(c.expected.firstPage?.[SLIDE_DECK_WORDS.note], c.label).toBe(
        printed,
      );
    }
  });

  it("the notes and hidden cases run on a PowerPoint .pptx too, not only the .odp", () => {
    const pptx = cases.filter((c) => c.container === "pptx");
    expect(pptx.some((c) => c.slides.notes && c.slides.hidden)).toBe(true);
    expect(pptx.some((c) => c.slides.notes && !c.slides.hidden)).toBe(true);
    expect(cases.filter((c) => c.container === "odp")).toHaveLength(4);
  });

  it("slidePdfVerdict tells notes pages after the slides from notes pages beside them", () => {
    const want = {
      pages: 4,
      words: ["A", "C", "N"],
      firstPage: { N: 2 },
    };
    // LibreOffice's order: both slides, then a notes page for each.
    expect(slidePdfVerdict(["A", "C", "A N", "C"], want).ok).toBe(true);
    // Each notes page beside its slide: the same pages and words.
    const beside = slidePdfVerdict(["A", "A N", "C", "C"], want);
    expect(beside.ok).toBe(false);
    expect(beside.detail).toMatch(/"N" first on page 2 \(want 3\)/);
    expect(slidePdfVerdict(["A", "C", "A", "C"], want).ok).toBe(false);
  });
});
