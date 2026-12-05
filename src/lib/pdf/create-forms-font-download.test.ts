import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFormFields } from "./create-forms";
import { PdfEngineError } from "./engine";
import {
  defaultFontByteSource,
  fontDownloadFailedMessage,
  resetFontCache,
  setFontByteSource,
  type FontByteSource,
} from "./unicode-font";

/**
 * Verifier finding (lane w3, 2026-11-29): a field the PDF already had is
 * redrawn when its box changes size (audit create-forms#6). If the font that
 * draws its answer cannot be DOWNLOADED, the run must stop with the font
 * module's own words ("check your connection"). Nothing pinned that: with the
 * `FontUnavailableError` rethrow neutered, every create-forms test stayed
 * green while an offline run told the reader to change their edit ("Keep its
 * old size…") when the real problem was the connection.
 *
 * The browser's own byte source is used, with `fetch` stubbed, so this is the
 * path a reader's run takes (as `flatten-font-download.test.ts` does).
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

/**
 * A form whose text field `name` holds `answer` in /V, its look drawn in the
 * built-in Helvetica for a placeholder, so building it fetches nothing.
 */
async function filled(answer: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([600, 800]);
  const field = doc.getForm().createTextField("name");
  field.addToPage(page, { x: 72, y: 700, width: 200, height: 24 });
  field.setText("x");
  field.updateAppearances(await doc.embedFont(StandardFonts.Helvetica));
  field.setText(answer);
  return doc.save({ updateFieldAppearances: false });
}

const widen = { page: 1, x: 72, y: 76, width: 400, height: 24 };

/** What createFormFields did: the refusal it threw, or that it finished. */
async function outcomeOf(input: Uint8Array) {
  try {
    await createFormFields(input, [], [{ name: "name", move: widen }]);
    return { finished: true };
  } catch (error) {
    expect(error).toBeInstanceOf(PdfEngineError);
    return { threw: (error as Error).message };
  }
}

describe("Create forms: redrawing a resized field when a font cannot be downloaded", () => {
  it("offline: the run stops with the connection message, not a hint to change the edit", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.reject(new TypeError("Failed to fetch")),
    );
    const outcome = await outcomeOf(await filled("ঢাকা শহর"));
    expect(outcome).toEqual({
      threw: fontDownloadFailedMessage("The Bengali font"),
    });
  });

  it("a response that arrives !ok stops the run too, with its status", async () => {
    vi.stubGlobal("fetch", async () => new Response("", { status: 503 }));
    const outcome = await outcomeOf(await filled("ঢাকা শহর"));
    expect(outcome).toHaveProperty("threw");
    const threw = (outcome as { threw: string }).threw;
    expect(threw).toContain("(503)");
    expect(threw).not.toContain("Keep its old size");
  });

  it("positive control: an answer no shipped face draws is still refused as the field's own problem", async () => {
    // No download is attempted for it, so the stub must never be called.
    const fetched: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      fetched.push(String(url));
      return Promise.reject(new TypeError("Failed to fetch"));
    });
    const outcome = await outcomeOf(await filled("مرحبا"));
    expect(outcome).toHaveProperty("threw");
    expect((outcome as { threw: string }).threw).toMatch(
      /“name”.*Keep its old size/s,
    );
    expect(fetched).toEqual([]);
  });

  it("positive control: an answer in the built-in alphabet needs no download", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.reject(new TypeError("Failed to fetch")),
    );
    expect(await outcomeOf(await filled("Ada Lovelace"))).toEqual({
      finished: true,
    });
  });
});
