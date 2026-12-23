/**
 * The stored-Blob ZIP (`./zip-blobs`), opened by JSZip, which shares no code
 * with it and checks every checksum when asked to.
 */
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { zipBlobs } from "./zip-blobs";

const open = async (blob: Blob) =>
  JSZip.loadAsync(await blob.arrayBuffer(), { checkCRC32: true });

describe("zipBlobs", () => {
  it("every entry comes back byte for byte, in order, under its own name", async () => {
    const files = [
      {
        name: "Räksmörgås-page-1.tif",
        blob: new Blob([Uint8Array.of(1, 2, 3)]),
      },
      { name: "b.tif", blob: new Blob([new Uint8Array(70_000).fill(7)]) },
      { name: "c.tif", bytes: Uint8Array.of(9) },
      { name: "empty.tif", blob: new Blob([]) },
    ];
    const zip = await open(await zipBlobs(files));
    expect(Object.keys(zip.files)).toEqual([
      "Räksmörgås-page-1.tif",
      "b.tif",
      "c.tif",
      "empty.tif",
    ]);
    expect([...(await zip.file("c.tif")!.async("uint8array"))]).toEqual([9]);
    const big = await zip.file("b.tif")!.async("uint8array");
    expect(big.length).toBe(70_000);
    expect(big.every((v) => v === 7)).toBe(true);
  });

  it("refuses two files of one name instead of losing one", async () => {
    const twin = { name: "a.tif", bytes: Uint8Array.of(1) };
    await expect(zipBlobs([twin, twin])).rejects.toThrow("share a name");
  });

  it("reads one file at a time: the next is not opened until the last is done", async () => {
    let open = 0;
    let most = 0;
    const files = Array.from({ length: 5 }, (_, i) => {
      const blob = new Blob([new Uint8Array(100).fill(i)]);
      const read = blob.arrayBuffer.bind(blob);
      blob.arrayBuffer = async () => {
        most = Math.max(most, ++open);
        const out = await read();
        await new Promise((r) => setTimeout(r, 1));
        open--;
        return out;
      };
      return { name: `${i}.tif`, blob };
    });
    await zipBlobs(files);
    expect(most).toBe(1);
  });
});
