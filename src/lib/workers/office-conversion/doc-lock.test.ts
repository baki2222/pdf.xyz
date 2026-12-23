// @vitest-environment node
/**
 * Audit wave 2 word-to-pdf#8: a legacy .doc with an open password is named as
 * one, before LibreOffice runs. Until 2026-12-23 it reached soffice, which
 * exits 0 with no PDF, and the user read the generic "could not be converted".
 *
 * The fixtures are files Word and LibreOffice locked themselves
 * (`src/tests/doc-locked-fixtures/PROVENANCE.txt`).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createOfficeConversionProcessor } from "../processor/office-conversion";
import { isEncryptedDoc } from "./doc-lock";
import { DOC_FIXTURES, docFixture } from "@/tests/locked-doc";

const PDF = new TextEncoder().encode("%PDF-1.7\n1 0 obj<<>>endobj\n%%EOF\n");

describe("isEncryptedDoc", () => {
  it("health: the fixtures are the files PROVENANCE records", () => {
    const text = readFileSync(
      "src/tests/doc-locked-fixtures/PROVENANCE.txt",
      "utf8",
    );
    for (const { name } of DOC_FIXTURES)
      expect(text).toContain(
        `${createHash("sha256").update(docFixture(name)).digest("hex")}  ${name}`,
      );
  });

  it("tells each locked file from its unlocked twin", () => {
    for (const { name, locked } of DOC_FIXTURES)
      expect(isEncryptedDoc(docFixture(name)), name).toBe(locked);
  });

  it("a fixed offset would not do: the two writers put the stream in different places", () => {
    // 0xA5EC, the Word header's first two bytes. Health for the case above:
    // both the ordinary and the mini stream path are exercised.
    const at = (name: "word-locked.doc" | "libreoffice-locked.doc") => {
      const b = docFixture(name);
      return b.findIndex((v, i) => v === 0xec && b[i + 1] === 0xa5);
    };
    expect(at("word-locked.doc")).toBe(512);
    expect(at("libreoffice-locked.doc")).toBeGreaterThan(512);
  });

  it("is false, and never throws or hangs, on cut, scrambled and other files", () => {
    const base = docFixture("word-locked.doc");
    for (let n = 0; n < base.length; n += 97)
      expect(() => isEncryptedDoc(base.subarray(0, n))).not.toThrow();
    // Every header and directory field set to values out of range.
    for (const at of [30, 32, 44, 48, 60, 64, 68, 72, 76]) {
      for (const v of [0, 0x7f, 0xff]) {
        const b = base.slice();
        b.fill(v, at, at + 4);
        expect(() => isEncryptedDoc(b)).not.toThrow();
      }
    }
    // A sector chain that points at itself ends.
    const looped = base.slice();
    for (let i = 512; i < looped.length - 4; i += 4)
      if (looped[i] === 0xfe && looped[i + 1] === 0xff)
        looped.fill(0, i, i + 4);
    expect(() => isEncryptedDoc(looped)).not.toThrow();
    expect(isEncryptedDoc(new Uint8Array(0))).toBe(false);
    expect(isEncryptedDoc(PDF)).toBe(false);
    // An OLE file that is not a Word document: the stream renamed.
    const other = base.slice();
    const name = [..."WordDocument"].flatMap((c) => [c.charCodeAt(0), 0]);
    const dir = other.findIndex((_, i) =>
      name.every((v, j) => other[i + j] === v),
    );
    expect(dir).toBeGreaterThan(0);
    other[dir] = "X".charCodeAt(0);
    expect(isEncryptedDoc(other)).toBe(false);
  });
});

describe("the job a locked .doc gets", () => {
  async function run(name: string, bytes: Uint8Array) {
    const convertToPdf = vi.fn(async () => PDF);
    const result = await createOfficeConversionProcessor({
      libreoffice: { convertToPdf },
    }).process({
      tool: "word-to-pdf",
      options: {},
      inputs: [
        {
          fileId: "f",
          filename: name,
          contentType: "application/msword",
          bytes,
        },
      ],
    });
    return { result, starts: convertToPdf.mock.calls.length };
  }

  it("names the password and where Word removes it, once, before LibreOffice", async () => {
    for (const { name, locked } of DOC_FIXTURES) {
      const { result, starts } = await run(name, docFixture(name));
      expect(result.ok, name).toBe(!locked);
      expect(starts, name).toBe(locked ? 0 : 1);
      if (result.ok) continue;
      expect(result.error.retryable).toBe(false);
      expect(result.error.message).toMatch(/password-protected/);
      expect(result.error.message).toMatch(
        /in Word \(File > Info > Protect Document\)/,
      );
    }
  });
});
