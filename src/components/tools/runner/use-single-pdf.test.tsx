// @vitest-environment jsdom
/**
 * The file that is open is the last one that was given (2026-12-26).
 *
 * Two ways an answer about one file stood beside another: a PDF that took long
 * to read came over the one chosen after it, and an editor was kept for a new
 * file with the old one's name, size and date (two edits of a price, two
 * files out of one zip).
 */
import { act, cleanup, renderHook } from "@testing-library/react";
import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect, it } from "vitest";
import { editorKey, useSinglePdf } from "./use-single-pdf";

afterEach(cleanup);

/** A PDF of `pages` pages whose bytes come when `arrive` is called. */
async function heldPdf(name: string, pages: number) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([200, 200]);
  const bytes = await doc.save();
  const file = new File([bytes as BlobPart], name, {
    type: "application/pdf",
    lastModified: 1000,
  });
  let arrive = () => {};
  const held = new Promise<ArrayBuffer>((resolve) => {
    arrive = () => resolve(bytes.slice().buffer as ArrayBuffer);
  });
  Object.defineProperty(file, "arrayBuffer", {
    value: () => held,
    configurable: true,
  });
  return { file, arrive: () => arrive() };
}

describe("a file that takes long to read", () => {
  it("does not come over the one chosen after it", async () => {
    const slow = await heldPdf("slow.pdf", 1);
    const fast = await heldPdf("fast.pdf", 2);
    const { result } = renderHook(() => useSinglePdf());
    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = result.current.open(slow.file);
      second = result.current.open(fast.file);
    });
    expect(result.current.loading).toBe(true);
    await act(async () => {
      fast.arrive();
      await second;
    });
    expect(result.current.pdf?.file).toBe(fast.file);
    expect(result.current.loading).toBe(false);
    await act(async () => {
      slow.arrive();
      await first;
    });
    expect(result.current.pdf?.file).toBe(fast.file);
    expect(result.current.pdf?.pageCount).toBe(2);
  });

  it("nor one that cannot be read, with its error", async () => {
    const slow = await heldPdf("slow.pdf", 1);
    Object.defineProperty(slow.file, "arrayBuffer", {
      value: async () => {
        await held;
        return new Uint8Array([1, 2, 3]).buffer;
      },
    });
    let fail = () => {};
    const held = new Promise<void>((resolve) => (fail = resolve));
    const fast = await heldPdf("fast.pdf", 2);
    const { result } = renderHook(() => useSinglePdf());
    let first!: Promise<void>;
    await act(async () => {
      first = result.current.open(slow.file);
      const second = result.current.open(fast.file);
      fast.arrive();
      await second;
    });
    await act(async () => {
      fail();
      await first;
    });
    expect(result.current.error).toBeNull();
    expect(result.current.pdf?.file).toBe(fast.file);
  });

  it("nor an empty page, after Start over", async () => {
    const slow = await heldPdf("slow.pdf", 1);
    const { result } = renderHook(() => useSinglePdf());
    let first!: Promise<void>;
    act(() => {
      first = result.current.open(slow.file);
    });
    act(() => result.current.clear());
    expect(result.current.loading).toBe(false);
    await act(async () => {
      slow.arrive();
      await first;
    });
    expect(result.current.pdf).toBeNull();
  });

  it("CONTROL: alone, it opens", async () => {
    const slow = await heldPdf("slow.pdf", 3);
    const { result } = renderHook(() => useSinglePdf());
    await act(async () => {
      const opened = result.current.open(slow.file);
      slow.arrive();
      await opened;
    });
    expect(result.current.pdf?.pageCount).toBe(3);
  });
});

describe("the key of an open file's editor", () => {
  it("is new for each file opened, with the same name, size and date too", async () => {
    const { result } = renderHook(() => useSinglePdf());
    const keys: number[] = [];
    for (let i = 0; i < 2; i++) {
      const same = await heldPdf("contract.pdf", 1);
      await act(async () => {
        const opened = result.current.open(same.file);
        same.arrive();
        await opened;
      });
      const pdf = result.current.pdf!;
      keys.push(editorKey(pdf));
      // And the same as long as the file is.
      expect(editorKey(pdf)).toBe(keys[i]);
    }
    expect(keys[0]).not.toBe(keys[1]);
  });

  it("and the password field's, for each file refused", () => {
    const refusal = () => ({
      message: "This PDF is encrypted.",
      file: new File(["x"], "contract.pdf", { lastModified: 1000 }),
    });
    const [one, two] = [refusal(), refusal()];
    expect(editorKey(one)).toBe(editorKey(one));
    expect(editorKey(one)).not.toBe(editorKey(two));
  });
});
