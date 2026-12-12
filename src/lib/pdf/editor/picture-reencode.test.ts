// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_EDIT_IMAGE_BYTES } from "@/lib/pdf/edit";
import {
  isWebp,
  pdfPictureIfWebp,
  readEditPicture,
  webpHasAlpha,
} from "./picture-reencode";

/**
 * Audit edit-pdf#7 (2026-12-06): a WebP picture — what phones and browsers
 * now save by default — was refused by Edit PDF's image picker ("must be a
 * PNG or JPG"). `pdfPictureIfWebp` turns one into a picture a PDF can hold
 * and hands every other file back as it is.
 *
 * HISTORY (review 2026-12-06, inverted not deleted): the first version
 * (`pngIfWebp`) made EVERY WebP a lossless PNG, and these tests pinned that
 * ("comes back as PNG bytes"). On the served page a 525 KB WebP photo then
 * made a 3.98 MB PDF (the same picture as a JPEG: 484 KB), and a 4.3 MB
 * phone-size WebP photo was refused as "must be a PNG, JPG or WebP picture
 * under 10 MB" because its PNG was over 10 MB. Now a WebP with no
 * transparency becomes a JPEG and keeps a PNG only for transparency, and the
 * limit is checked on the file as picked, with its own message when only the
 * converted copy is over it.
 *
 * jsdom has no image decoder, so the browser's calls are stubbed here; the
 * e2e (`edit-pdf-webp.spec.ts`) runs the real ones, with a photo-size WebP.
 */

const chunk = (fourcc: string, rest: number[]) =>
  Uint8Array.from([
    ...[..."RIFF"].map((c) => c.charCodeAt(0)),
    0x40,
    0,
    0,
    0,
    ...[..."WEBP"].map((c) => c.charCodeAt(0)),
    ...[...fourcc].map((c) => c.charCodeAt(0)),
    0x20,
    0,
    0,
    0,
    ...rest,
    ...new Array(16).fill(0),
  ]);
/** Simple lossy WebP: no transparency. */
const LOSSY = chunk("VP8 ", [0x9d, 0x01, 0x2a, 0, 0]);
/** Lossless, alpha-is-used bit (bit 28 of the header word) SET. */
const LOSSLESS_ALPHA = chunk("VP8L", [0x2f, 0xef, 0xc0, 0x13, 0x10]);
/** Lossless, alpha-is-used bit CLEAR. */
const LOSSLESS_OPAQUE = chunk("VP8L", [0x2f, 0xef, 0xc0, 0x13, 0x00]);
/** Extended, alpha flag SET (0x10), and CLEAR (only the ICC flag). */
const EXTENDED_ALPHA = chunk("VP8X", [0x10, 0, 0, 0]);
const EXTENDED_OPAQUE = chunk("VP8X", [0x20, 0, 0, 0]);

const PNG_OUT = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d,
]);
const JPEG_OUT = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0, 0]);

function stubBrowserDecoder(opts: { fail?: boolean; outBytes?: number } = {}) {
  const decoded: Blob[] = [];
  const close = vi.fn();
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async (blob: Blob) => {
      decoded.push(blob);
      if (opts.fail) throw new DOMException("bad", "InvalidStateError");
      return { width: 3, height: 2, close };
    }),
  );
  const drawn: unknown[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    () =>
      ({
        drawImage: (image: unknown) => drawn.push(image),
      }) as unknown as CanvasRenderingContext2D,
  );
  const types: string[] = [];
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    cb,
    type,
  ) {
    types.push(`${type} ${this.width}x${this.height}`);
    const head = type === "image/jpeg" ? JPEG_OUT : PNG_OUT;
    const body = new Uint8Array(Math.max(head.length, opts.outBytes ?? 0));
    body.set(head);
    cb(new Blob([body as BlobPart], { type: type ?? "image/png" }));
  });
  return { decoded, drawn, types, close };
}

const webpFile = (bytes: Uint8Array, name = "photo.webp") =>
  new File([bytes as BlobPart], name, { type: "image/webp" });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("webpHasAlpha: the header says, both ways", () => {
  it("each first-chunk kind, transparent and not", () => {
    expect(webpHasAlpha(LOSSY)).toBe(false);
    expect(webpHasAlpha(LOSSLESS_OPAQUE)).toBe(false);
    expect(webpHasAlpha(EXTENDED_OPAQUE)).toBe(false);
    expect(webpHasAlpha(LOSSLESS_ALPHA)).toBe(true);
    expect(webpHasAlpha(EXTENDED_ALPHA)).toBe(true);
  });

  it("anything unrecognised counts as transparent (PNG, never a black JPEG)", () => {
    expect(webpHasAlpha(chunk("ANIM", [0, 0, 0, 0]))).toBe(true);
    expect(webpHasAlpha(LOSSY.subarray(0, 16))).toBe(true);
    expect(webpHasAlpha(PNG_OUT)).toBe(true);
  });
});

describe("pdfPictureIfWebp (audit edit-pdf#7)", () => {
  it("a WebP with no transparency comes back as a JPEG at its own size, same name", async () => {
    for (const bytes of [LOSSY, LOSSLESS_OPAQUE, EXTENDED_OPAQUE]) {
      const stub = stubBrowserDecoder();
      const file = webpFile(bytes);
      const out = await pdfPictureIfWebp(file);
      expect(stub.decoded).toHaveLength(1);
      expect(stub.drawn).toHaveLength(1);
      expect(stub.types).toEqual(["image/jpeg 3x2"]);
      expect(stub.close).toHaveBeenCalled();
      expect(out).not.toBe(file);
      expect(out.type).toBe("image/jpeg");
      expect(out.name).toBe("photo.webp");
      expect(new Uint8Array(await out.arrayBuffer()).subarray(0, 3)).toEqual(
        JPEG_OUT.subarray(0, 3),
      );
      vi.restoreAllMocks();
    }
  });

  it("a WebP with transparency comes back as a PNG, which keeps it", async () => {
    for (const bytes of [LOSSLESS_ALPHA, EXTENDED_ALPHA]) {
      const stub = stubBrowserDecoder();
      const out = await pdfPictureIfWebp(webpFile(bytes, "sig.webp"));
      expect(stub.types).toEqual(["image/png 3x2"]);
      expect(out.type).toBe("image/png");
      expect(out.name).toBe("sig.webp");
      vi.restoreAllMocks();
    }
  });

  it("finds a WebP by its bytes, whatever the name or type says", async () => {
    stubBrowserDecoder();
    const file = new File([LOSSY as BlobPart], "scan.png", {
      type: "image/png",
    });
    const out = await pdfPictureIfWebp(file);
    expect(out).not.toBe(file);
    expect(out.type).toBe("image/jpeg");
  });

  it("POSITIVE CONTROL: a PNG, a JPEG and a non-image come back untouched, never decoded", async () => {
    const stub = stubBrowserDecoder();
    for (const [name, bytes] of [
      ["a.png", PNG_OUT],
      ["a.jpg", JPEG_OUT],
      // RIFF, but a WAVE: the 4CC at offset 8 decides, not the container.
      [
        "a.wav",
        Uint8Array.from([
          0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x41, 0x56, 0x45,
        ]),
      ],
    ] as const) {
      const file = new File([bytes as BlobPart], name);
      expect(await pdfPictureIfWebp(file), name).toBe(file);
    }
    expect(stub.decoded).toHaveLength(0);
  });

  it("a WebP the browser cannot decode is named in a plain refusal", async () => {
    stubBrowserDecoder({ fail: true });
    await expect(
      pdfPictureIfWebp(webpFile(LOSSY, "broken.webp")),
    ).rejects.toThrow('"broken.webp" could not be read as a WebP picture.');
  });

  it("isWebp: health check on the fixtures, both ways", () => {
    for (const bytes of [LOSSY, LOSSLESS_ALPHA, EXTENDED_OPAQUE])
      expect(isWebp(bytes)).toBe(true);
    expect(isWebp(LOSSY.subarray(0, 11))).toBe(false);
    expect(isWebp(PNG_OUT)).toBe(false);
  });
});

describe("readEditPicture: Edit PDF's pick, with a refusal that is true of the file", () => {
  it("a WebP photo is placed as a JPEG", async () => {
    stubBrowserDecoder();
    const out = await readEditPicture(webpFile(LOSSY));
    expect(out.format).toBe("jpg");
  });

  it("a transparent WebP is placed as a PNG", async () => {
    stubBrowserDecoder();
    const out = await readEditPicture(webpFile(EXTENDED_ALPHA));
    expect(out.format).toBe("png");
  });

  it("a PNG and a JPEG are placed as they are (positive control)", async () => {
    const stub = stubBrowserDecoder();
    expect(
      (await readEditPicture(new File([PNG_OUT as BlobPart], "a.png"))).format,
    ).toBe("png");
    expect(
      (await readEditPicture(new File([JPEG_OUT as BlobPart], "a.jpg"))).format,
    ).toBe("jpg");
    expect(stub.decoded).toHaveLength(0);
  });

  it("a file over the limit AS PICKED says so, and is never decoded", async () => {
    const stub = stubBrowserDecoder();
    const big = new File(
      [LOSSY as BlobPart, new Uint8Array(MAX_EDIT_IMAGE_BYTES) as BlobPart],
      "huge.webp",
    );
    await expect(readEditPicture(big)).rejects.toThrow(
      '"huge.webp" is over 10 MB. Pick a smaller picture.',
    );
    expect(stub.decoded).toHaveLength(0);
  });

  it("a WebP under the limit whose PDF copy is over it gets a message that does not deny it is a WebP under 10 MB", async () => {
    stubBrowserDecoder({ outBytes: MAX_EDIT_IMAGE_BYTES + 1 });
    const err = await readEditPicture(webpFile(LOSSY)).catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe(
      '"photo.webp" is a WebP under 10 MB, but turned into a picture a PDF can hold it is over 10 MB. Pick a smaller picture.',
    );
    expect((err as Error).message).not.toMatch(/must be a PNG/);
  });

  it("a file that is no picture at all is refused as before", async () => {
    stubBrowserDecoder();
    await expect(
      readEditPicture(new File(["hello"], "notes.png")),
    ).rejects.toThrow(
      '"notes.png" must be a PNG, JPG or WebP picture under 10 MB.',
    );
  });
});
