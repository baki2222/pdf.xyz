import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import {
  FORMATS,
  UNSUPPORTED_FORMATS,
  converterToPdf,
} from "@/lib/intent/formats";
import { TOOL_DIRECTORY } from "@/lib/tools/directory.generated";
import {
  RENAMED_CONVERTERS,
  renamedFileHint,
  renamedFormat,
} from "./renamed-file-hint";

/**
 * Audit repair-pdf#6 (2026-12-06): a JPG, PNG, Word file or saved web page
 * renamed `.pdf` reached our server and came back "missing %PDF- header".
 * Each fixture here is a real file of its kind, named `.pdf`, and must be
 * named for what it is with the right converter; a real PDF and a damaged
 * one (what Repair PDF is FOR) must not be.
 */

const PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
    "base64",
  ),
);
// The first bytes of a JFIF JPEG: SOI, APP0 "JFIF".
const JPEG = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const HTML = new TextEncoder().encode(
  "﻿\n  <!DOCTYPE html>\n<html><head><title>Saved page</title></head><body>Hi</body></html>",
);

async function office(part: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("[Content_Types].xml", "<Types/>");
  zip.file(part, "<x/>");
  return zip.generateAsync({ type: "uint8array" });
}

async function docx(): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
  );
  zip.file("_rels/.rels", "<Relationships/>");
  zip.file("word/document.xml", "<w:document/>");
  return zip.generateAsync({ type: "uint8array" });
}

const ends = (bytes: Uint8Array) =>
  [
    bytes.subarray(0, 65536),
    bytes.subarray(Math.max(0, bytes.length - 65536)),
  ] as const;

/** The hint a file named `<name>.pdf` with these bytes gets. */
function hintFor(bytes: Uint8Array, name = "contract.pdf") {
  const [head, tail] = ends(bytes);
  return renamedFileHint({ name }, head, tail, "Repair PDF");
}

describe("renamedFileHint (audit repair-pdf#6)", () => {
  it("names each renamed fixture and links its converter", async () => {
    const cases: [string, Uint8Array, string, string][] = [
      ["PNG", PNG, "a PNG picture", "png-to-pdf"],
      ["JPG", JPEG, "a JPG picture", "jpg-to-pdf"],
      ["DOCX", await docx(), "a Word document", "word-to-pdf"],
      ["HTML", HTML, "a saved web page (HTML)", "html-to-pdf"],
      // The other two Office packages the tool page names.
      [
        "XLSX",
        await office("xl/workbook.xml"),
        "an Excel spreadsheet",
        "excel-to-pdf",
      ],
      [
        "PPTX",
        await office("ppt/presentation.xml"),
        "a PowerPoint presentation",
        "powerpoint-to-pdf",
      ],
    ];
    for (const [format, bytes, what, slug] of cases) {
      const hint = hintFor(bytes);
      expect(hint, format).not.toBeNull();
      expect(hint!.format).toBe(format);
      expect(hint!.sentence).toContain(
        `"contract.pdf" is really ${what}, not a PDF`,
      );
      expect(hint!.converter?.slug).toBe(slug);
      expect(hint!.sentence).toContain(`with ${hint!.converter!.name} first.`);
    }
  });

  it("POSITIVE CONTROL: a real PDF, and a damaged one, get no hint", async () => {
    const doc = await PDFDocument.create();
    doc.addPage([200, 200]);
    const pdf = await doc.save();
    expect(hintFor(pdf)).toBeNull();
    // Damaged: the header survives, the rest is garbage. Repair's job.
    const damaged = new Uint8Array([
      ...pdf.subarray(0, 40),
      ...new Uint8Array(500).fill(7),
    ]);
    expect(hintFor(damaged)).toBeNull();
    // No signature at all is not evidence of anything else.
    expect(
      renamedFormat(new Uint8Array(64).fill(1), new Uint8Array(), "x.pdf"),
    ).toBeNull();
  });

  it("a ZIP with no Office part names is a ZIP, with no converter", async () => {
    const zip = new JSZip();
    zip.file("notes.txt", "hello");
    const bytes = await zip.generateAsync({ type: "uint8array" });
    const hint = hintFor(bytes);
    expect(hint?.format).toBe("ZIP");
    expect(hint?.converter).toBeNull();
    expect(hint?.sentence).toMatch(
      /is really a ZIP archive, not a PDF, so Repair PDF cannot repair it\.$/,
    );
  });

  it("finds a Word package by the central directory when its first part is not word/", async () => {
    // Pad the first entry so `word/document.xml` is only named in the tail.
    const zip = new JSZip();
    zip.file("[Content_Types].xml", "x".repeat(200_000), {
      compression: "STORE",
    });
    zip.file("word/document.xml", "<w:document/>");
    const bytes = await zip.generateAsync({ type: "uint8array" });
    const [head] = ends(bytes);
    expect(new TextDecoder("latin1").decode(head)).not.toContain(
      "word/document.xml",
    );
    expect(hintFor(bytes)?.format).toBe("DOCX");
  });

  it("the converter table is the catalogue's own rule, for every format, both ways", () => {
    const every = [...FORMATS, ...UNSUPPORTED_FORMATS];
    // Health: the format list is the whole vocabulary, not a stub.
    expect(every.length).toBeGreaterThan(25);
    for (const format of every) {
      const tool = converterToPdf(format, TOOL_DIRECTORY);
      expect(RENAMED_CONVERTERS[format] ?? null, format).toEqual(
        tool ? { slug: tool.slug, name: tool.name } : null,
      );
    }
    // And the table names nothing outside the vocabulary.
    for (const key of Object.keys(RENAMED_CONVERTERS))
      expect(every as readonly string[]).toContain(key);
  });
});
