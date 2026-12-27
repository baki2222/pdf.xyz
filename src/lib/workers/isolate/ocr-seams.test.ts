// @vitest-environment node
/**
 * OCR's own reads of a visitor's PDF run in the child too: the four tools run
 * OCR first when asked, so a file could otherwise still hold the daemon on
 * its way to them. What a stopped read means is each read's own: the Redo
 * pre-pass refuses for good, and the two questions answer "unknown".
 */
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { solidPng } from "@/tests/epub-fixtures";
import { rc4EncryptedPdf } from "@/tests/pdf-office-fixtures";
import { OcrEngineRefusal } from "../ocr-engine-errors";
import { createNativeOcrRunner } from "../ocr-native";
import { resolveNativeOcrConfig } from "../ocr-native-config";
import { pictureUnderWords } from "../ocr-light/picture";
import { stripInvisibleText } from "../strip-invisible-text";
import { isolatedOcrSeams } from "./deps";

const ENTRY = path.resolve(__dirname, "../../../tests/isolate/bad.child.ts");
const says = (what: string) => new TextEncoder().encode(what);

describe("a read that has to be ended", () => {
  const slow = isolatedOcrSeams({}, { entry: ENTRY, wallMs: 500 });
  const small = isolatedOcrSeams({}, { entry: ENTRY, heapMb: 128 });

  it.each([
    [slow, "spin", "took-too-long"],
    [small, "heap", "too-much-memory"],
  ] as const)(
    "%#: the Redo pre-pass (%s) refuses, for good",
    async (seams, what, kind) => {
      const error = await seams.stripInvisibleText(says(what)).catch((e) => e);
      expect(error).toBeInstanceOf(OcrEngineRefusal);
      expect((error as OcrEngineRefusal).kind).toBe(kind);
    },
    60_000,
  );

  it("the two questions are answered with unknown", async () => {
    expect(await slow.countPages(says("spin"))).toBeNull();
    expect(await slow.opensWithoutPassword(says("spin"))).toBeNull();
  }, 60_000);

  it("a crash of the pre-pass is not a refusal, so it may be retried", async () => {
    const error = await slow.stripInvisibleText(says("exit")).catch((e) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(OcrEngineRefusal);
  }, 60_000);
});

describe("the picture under OCR's words", () => {
  const wordsPage = async () => {
    const doc = await PDFDocument.create();
    doc.addPage([300, 300]).drawText("word", { x: 20, y: 100 });
    return doc.save({ useObjectStreams: false });
  };
  const picture = solidPng(30);

  it("gives what it gives here", async () => {
    const words = await wordsPage();
    const here = await pictureUnderWords(words, picture);
    expect(Buffer.from(here).includes("/Picture")).toBe(true);
    const apart = isolatedOcrSeams(process.env);
    expect(
      Buffer.compare(await apart.pictureUnderWords(words, picture), here),
    ).toBe(0);
  }, 60_000);

  it("a read that stops is thrown, and the picture is then read as it came", async () => {
    const slow = isolatedOcrSeams({}, { entry: ENTRY, wallMs: 500 });
    await expect(
      slow.pictureUnderWords(says("spin"), picture),
    ).rejects.toThrow();
  }, 60_000);
});

describe("an ordinary read", () => {
  const seams = isolatedOcrSeams(process.env);

  it("gives what the reader gives here", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]).drawText("kept", { x: 20, y: 100 });
    doc.addPage([200, 200]);
    const pdf = await doc.save();
    expect(await seams.countPages(pdf)).toBe(2);
    const here = await stripInvisibleText(pdf);
    expect((await seams.stripInvisibleText(pdf)).bytes).toEqual(
      new Uint8Array(here.bytes),
    );
  }, 60_000);

  it("chooses OCR's refusal of an encrypted file, through the real runner", async () => {
    const config = resolveNativeOcrConfig({ PDFXYZ_OCR: "on" });
    if (!config.enabled) throw new Error("OCR is not enabled here");
    const runner = createNativeOcrRunner(config, {
      ...seams,
      resolveOnPath: () => true,
      exec: () => Promise.reject(Object.assign(new Error("8"), { code: 8 })),
    });
    const kindFor = (userPassword: string) =>
      runner({
        options: {
          languages: ["eng"],
          outputMode: "searchable-pdf",
        } as never,
        inputs: [
          {
            fileId: "f_ocrseams0001",
            filename: "in.pdf",
            contentType: "application/pdf",
            bytes: rc4EncryptedPdf({ userPassword, ownerPassword: "owner" }),
          },
        ],
      }).catch((error: OcrEngineRefusal) => error.kind);
    expect(await kindFor("")).toBe("restricted");
    expect(await kindFor("needed")).toBe("encrypted");
  }, 60_000);
});
