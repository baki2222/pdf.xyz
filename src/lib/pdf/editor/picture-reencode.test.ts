// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { isWebp, pngIfWebp } from "./picture-reencode";

/**
 * Audit edit-pdf#7 (2026-12-06): a WebP picture or signature — what phones
 * and browsers now save by default — was refused by Edit PDF's image picker
 * ("must be a PNG or JPG") and hidden from Sign PDF's. `pngIfWebp` turns one
 * into a PNG the existing paths take, and hands every other file back as it
 * is. jsdom has no image decoder, so the browser's two calls are stubbed
 * here; the e2e (`edit-pdf-webp.spec.ts`) runs the real ones.
 */

// The first bytes of a WebP: "RIFF", a size, "WEBP", then a "VP8L" chunk.
const WEBP_BYTES = Uint8Array.from([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50,
  0x38, 0x4c,
]);
const PNG_OUT = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

function stubBrowserDecoder(opts: { fail?: boolean } = {}) {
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
    cb(new Blob([PNG_OUT], { type: "image/png" }));
  });
  return { decoded, drawn, types, close };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("pngIfWebp (audit edit-pdf#7)", () => {
  it("a WebP is drawn at its own size and comes back as PNG bytes, same name", async () => {
    const stub = stubBrowserDecoder();
    const file = new File([WEBP_BYTES as BlobPart], "sig.webp", {
      type: "image/webp",
    });
    const out = await pngIfWebp(file);
    expect(stub.decoded).toHaveLength(1);
    expect(stub.drawn).toHaveLength(1);
    expect(stub.types).toEqual(["image/png 3x2"]);
    expect(stub.close).toHaveBeenCalled();
    expect(out).not.toBe(file);
    expect(out.type).toBe("image/png");
    expect(out.name).toBe("sig.webp");
    expect(new Uint8Array(await out.arrayBuffer())).toEqual(PNG_OUT);
  });

  it("finds a WebP by its bytes, whatever the name or type says", async () => {
    stubBrowserDecoder();
    const file = new File([WEBP_BYTES as BlobPart], "scan.png", {
      type: "image/png",
    });
    expect((await pngIfWebp(file)).type).toBe("image/png");
    expect(await pngIfWebp(file)).not.toBe(file);
  });

  it("POSITIVE CONTROL: a PNG, a JPEG and a non-image come back untouched, never decoded", async () => {
    const stub = stubBrowserDecoder();
    for (const [name, bytes] of [
      ["a.png", PNG_OUT],
      ["a.jpg", Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])],
      // RIFF, but a WAVE: the 4CC at offset 8 decides, not the container.
      [
        "a.wav",
        Uint8Array.from([
          0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x41, 0x56, 0x45,
        ]),
      ],
    ] as const) {
      const file = new File([bytes as BlobPart], name);
      expect(await pngIfWebp(file), name).toBe(file);
    }
    expect(stub.decoded).toHaveLength(0);
  });

  it("a WebP the browser cannot decode is named in a plain refusal", async () => {
    stubBrowserDecoder({ fail: true });
    const file = new File([WEBP_BYTES as BlobPart], "broken.webp");
    await expect(pngIfWebp(file)).rejects.toThrow(
      '"broken.webp" could not be read as a WebP picture.',
    );
  });

  it("isWebp: health check on the fixture, both ways", () => {
    expect(isWebp(WEBP_BYTES)).toBe(true);
    expect(isWebp(WEBP_BYTES.subarray(0, 11))).toBe(false);
    expect(isWebp(PNG_OUT)).toBe(false);
  });
});
