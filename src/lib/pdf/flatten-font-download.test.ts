import { PDFBool, PDFDocument, PDFHexString, PDFName } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flattenPdf } from "./flatten";
import { PdfEngineError } from "./engine";
import {
  defaultFontByteSource,
  fontDownloadFailedMessage,
  resetFontCache,
  setFontByteSource,
  type FontByteSource,
} from "./unicode-font";

/**
 * Review finding 7 (lane w3, 2026-11-29): Flatten PDF's per-field face choice
 * (audit flatten-pdf#5) caught every `PdfEngineError` from the font module and
 * turned it into "this field is left live". A dropped connection is also a
 * `PdfEngineError` by the time it leaves the font module, so going offline
 * mid-run skipped the field and finished with NOTHING flattened, under a
 * reason that said "check your connection" while calling the field the
 * problem. A download that fails is not the field's fault: the run stops, in
 * words, as every other mid-run fetch does (`font-download.test.ts`).
 *
 * The browser's own byte source is used, with `fetch` stubbed, so this is
 * the path a reader's run takes.
 */

let previous: FontByteSource;

beforeEach(() => {
  previous = setFontByteSource(defaultFontByteSource());
  resetFontCache();
});

afterEach(() => {
  setFontByteSource(previous);
  resetFontCache();
  vi.unstubAllGlobals();
});

/** A /NeedAppearances form with one Bengali answer only in /V. */
async function flagged(answer: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 600]);
  const form = doc.getForm();
  const field = form.createTextField("city");
  field.setText("");
  field.addToPage(page, { x: 40, y: 500, width: 300, height: 30 });
  await doc.save();
  field.acroField.dict.set(PDFName.of("V"), PDFHexString.fromText(answer));
  form.markFieldAsClean(field.ref);
  form.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);
  return doc.save({ updateFieldAppearances: false });
}

/** What flattenPdf did: the refusal it threw, or what it left. */
async function outcomeOf(input: Uint8Array) {
  try {
    const result = await flattenPdf(input);
    return { skipped: result.skipped, flattened: result.flattenedFields };
  } catch (error) {
    expect(error).toBeInstanceOf(PdfEngineError);
    return { threw: (error as Error).message };
  }
}

describe("Flatten PDF when a font cannot be downloaded", () => {
  it("offline: the run stops with the connection message, nothing is skipped", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.reject(new TypeError("Failed to fetch")),
    );
    const outcome = await outcomeOf(await flagged("ঢাকা"));
    expect(outcome).toEqual({
      threw: fontDownloadFailedMessage("The Bengali font"),
    });
  });

  it("a response that arrives !ok stops the run too, with its status", async () => {
    vi.stubGlobal("fetch", async () => new Response("", { status: 503 }));
    const outcome = await outcomeOf(await flagged("ঢাকা"));
    expect(outcome).toHaveProperty("threw");
    expect((outcome as { threw: string }).threw).toContain("(503)");
  });

  it("positive control: a script no shipped face draws still skips only that field", async () => {
    // No download is attempted for it, so the stub must never be called.
    const fetched: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      fetched.push(String(url));
      return Promise.reject(new TypeError("Failed to fetch"));
    });
    const outcome = await outcomeOf(await flagged("مرحبا"));
    expect(outcome).toHaveProperty("skipped");
    expect((outcome as { skipped: { name: string }[] }).skipped).toEqual([
      expect.objectContaining({ name: "city" }),
    ]);
  });
});
