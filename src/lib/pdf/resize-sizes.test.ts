// @native-canvas
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { IMAGE_PAGE_SIZES } from "./image-page-layout";
import { RESIZE_SIZES, resizePdf } from "./resize";
import { pageSizeCaption } from "@/components/tools/runner/resize-page-sizes";

/**
 * Resize PDF's named sizes (audit resize-pdf#5, 2026-11-06): A0, A1, A2, A6,
 * Tabloid / Ledger and Executive beside the five it shared with Image to PDF.
 * The list is Resize's own: `IMAGE_PAGE_SIZES` sits on OCR's first load and
 * feeds the scan and image tools, so it must not grow with it.
 *
 * Proven at the consumer: an A6 and a Tabloid result are re-opened with
 * pdf.js and the page a viewer shows is measured; the captions under the
 * page picker (`resize-page-sizes.ts`) are read for the new names.
 */

const mm = (value: number) => Math.round(((value * 72) / 25.4) * 100) / 100;

/** What each new size must measure, in points, portrait. */
const NEW_SIZES: Record<string, { label: string; w: number; h: number }> = {
  a0: { label: "A0", w: mm(841), h: mm(1189) },
  a1: { label: "A1", w: mm(594), h: mm(841) },
  a2: { label: "A2", w: mm(420), h: mm(594) },
  a6: { label: "A6", w: mm(105), h: mm(148) },
  tabloid: { label: "Tabloid / Ledger", w: 792, h: 1224 },
  executive: { label: "Executive", w: 522, h: 756 },
};

const require = createRequire(import.meta.url);
type Pdfjs = typeof import("pdfjs-dist");
let pdfjsPromise: Promise<Pdfjs> | null = null;
function pdfjs(): Promise<Pdfjs> {
  pdfjsPromise ??= import(
    /* @vite-ignore */ pathToFileURL(
      require.resolve("pdfjs-dist/legacy/build/pdf.mjs"),
    ).href
  ) as Promise<Pdfjs>;
  return pdfjsPromise;
}

/** Each page's size as pdf.js shows it, rounded to 0.01 pt. */
async function viewerSizes(bytes: Uint8Array): Promise<[number, number][]> {
  const lib = await pdfjs();
  const task = lib.getDocument({ data: bytes.slice(), verbosity: 0 });
  const doc = await task.promise;
  const out: [number, number][] = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const v = (await doc.getPage(n)).getViewport({ scale: 1 });
    out.push([
      Math.round(v.width * 100) / 100,
      Math.round(v.height * 100) / 100,
    ]);
  }
  await task.destroy();
  return out;
}

async function letterPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return doc.save();
}

describe("Resize PDF's named sizes", () => {
  it("offers A0, A1, A2, A6, Tabloid / Ledger and Executive at their real sizes", () => {
    for (const [id, want] of Object.entries(NEW_SIZES)) {
      const found = RESIZE_SIZES.find((s) => s.id === id);
      expect(found, id).toBeDefined();
      expect(found!.label).toBe(want.label);
      expect(found!.size).toEqual({ width: want.w, height: want.h });
    }
  });

  it("keeps the five sizes it had, A4 first, at the sizes Image to PDF uses", () => {
    expect(RESIZE_SIZES[0]!.id).toBe("a4");
    for (const id of ["a4", "letter", "legal", "a3", "a5"]) {
      const image = IMAGE_PAGE_SIZES.find((s) => s.id === id)!;
      const own = RESIZE_SIZES.find((s) => s.id === id)!;
      expect(own.size).toEqual(image.size);
      expect(own.label).toBe(image.label);
    }
  });

  it("leaves Image to PDF's table as it was (it is on OCR's first load)", () => {
    expect(IMAGE_PAGE_SIZES.map((s) => s.id)).toEqual([
      "fit",
      "a4",
      "letter",
      "legal",
      "a3",
      "a5",
    ]);
  });

  // Review of fix/audit-w5-w5b (2026-12-06): the chips ran A4, US Letter,
  // US Legal, A3, A5, A6, A2, A1, A0, so the A sizes jumped from small back
  // to large. A4 (the default) leads; after it, the US sheets sit together
  // and the other A sizes run large to small, read from the list the chips
  // are drawn from.
  it("lists the sizes in an order a reader can scan", () => {
    const ids = RESIZE_SIZES.map((s) => s.id);
    expect(ids[0]).toBe("a4");
    const iso = RESIZE_SIZES.slice(1).filter((s) => /^A[0-9]$/.test(s.label));
    // Health: the A sizes are all here.
    expect(iso.map((s) => s.label).sort()).toEqual([
      "A0",
      "A1",
      "A2",
      "A3",
      "A5",
      "A6",
    ]);
    const areas = iso.map((s) => s.size.width * s.size.height);
    expect(areas).toEqual([...areas].sort((x, y) => y - x));
    const isoAt = iso.map((s) => ids.indexOf(s.id));
    expect(isoAt).toEqual(
      Array.from({ length: iso.length }, (_, i) => isoAt[0]! + i),
    );
    const us = ["letter", "legal", "tabloid", "executive"].map((id) =>
      ids.indexOf(id as (typeof ids)[number]),
    );
    expect(Math.max(...us) - Math.min(...us)).toBe(us.length - 1);
  });

  it("has one entry per size and a unique label for each", () => {
    expect(new Set(RESIZE_SIZES.map((s) => s.id)).size).toBe(
      RESIZE_SIZES.length,
    );
    expect(new Set(RESIZE_SIZES.map((s) => s.label)).size).toBe(
      RESIZE_SIZES.length,
    );
  });

  it("names the new sizes under the page picker, portrait and landscape", () => {
    for (const want of Object.values(NEW_SIZES)) {
      expect(pageSizeCaption(want.w, want.h)).toBe(want.label);
      expect(pageSizeCaption(want.h, want.w)).toBe(`${want.label} landscape`);
    }
    // Positive control: a size with no name still reads in millimetres.
    expect(pageSizeCaption(400, 500)).toMatch(/ mm$/);
  });

  it("an A6 result opens at A6 in a viewer", async () => {
    const a6 = RESIZE_SIZES.find((s) => s.id === "a6")!.size;
    const out = await resizePdf(await letterPdf(), {
      ...a6,
      orientation: "match",
      mode: "fit",
    });
    expect(await viewerSizes(out.bytes)).toEqual([[a6.width, a6.height]]);
  });

  it("a Tabloid result opens at 11 × 17 in, and turns with Landscape", async () => {
    const tabloid = RESIZE_SIZES.find((s) => s.id === "tabloid")!.size;
    const portrait = await resizePdf(await letterPdf(), {
      ...tabloid,
      orientation: "match",
      mode: "fit",
    });
    expect(await viewerSizes(portrait.bytes)).toEqual([[792, 1224]]);
    const landscape = await resizePdf(await letterPdf(), {
      ...tabloid,
      orientation: "landscape",
      mode: "canvas",
    });
    expect(await viewerSizes(landscape.bytes)).toEqual([[1224, 792]]);
  });
});
