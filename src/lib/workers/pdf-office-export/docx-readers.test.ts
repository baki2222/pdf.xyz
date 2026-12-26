// @vitest-environment node
/**
 * The two flat readers (`./docx-read`, `./docx-text`) and an empty paragraph
 * written self-closing. Until #28 slice 2 (2026-11-15) `<w:p/>` was swallowed
 * by the opening-tag pattern up to the NEXT paragraph's `</w:p>`, so an empty
 * paragraph and the one after it read as one; docx-text had no self-closing
 * case at all. Our writer never writes `<w:p/>` (`docx-table.test.ts` pins
 * that), but a reader that can merge two paragraphs is not one a proof can
 * lean on.
 */
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { readDocxBody } from "./docx-read";
import { readDocxParagraphs } from "./docx-text";

async function docxOf(body: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr/></w:body></w:document>`,
  );
  return zip.generateAsync({ type: "uint8array" });
}

const BODY = `<w:p/><w:p><w:r><w:t>x</w:t></w:r></w:p>`;

describe("a page that starts with w:pageBreakBefore (since 2026-12-26)", () => {
  // The old form is still read: files made until that day have it.
  it.each([
    [
      "the new form",
      "<w:p><w:r><w:t>one</w:t></w:r></w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr></w:p><w:p><w:r><w:t>two</w:t></w:r></w:p>",
      [0, 1, 1],
    ],
    [
      "the old form",
      '<w:p><w:r><w:t>one</w:t></w:r></w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p><w:p><w:r><w:t>two</w:t></w:r></w:p>',
      [0, 0, 1],
    ],
  ])("both readers see the break: %s", async (_, xml, segments) => {
    const bytes = await docxOf(xml);
    expect(await readDocxParagraphs(bytes)).toEqual(["one", "\f", "two"]);
    const body = await readDocxBody(bytes);
    expect(body.paragraphs.map((p) => p.text)).toEqual(["one", "", "two"]);
    expect(body.paragraphs.map((p) => p.segment)).toEqual(segments);
  });
});

describe("an empty paragraph written self-closing", () => {
  it("docx-read reads <w:p/> then a paragraph as two paragraphs", async () => {
    const body = await readDocxBody(await docxOf(BODY));
    expect(body.paragraphs.map((p) => p.text)).toEqual(["", "x"]);
  });

  it("docx-text reads <w:p/> then a paragraph as two paragraphs", async () => {
    expect(await readDocxParagraphs(await docxOf(BODY))).toEqual(["", "x"]);
  });

  it("neither reads <w:pPr> or a paragraph with attributes as self-closing", async () => {
    const xml = `<w:p w:rsidR="00A1"><w:pPr/><w:r><w:t>a</w:t></w:r></w:p><w:p><w:r><w:t>b</w:t></w:r></w:p>`;
    expect(await readDocxParagraphs(await docxOf(xml))).toEqual(["a", "b"]);
    const body = await readDocxBody(await docxOf(xml));
    expect(body.paragraphs.map((p) => p.text)).toEqual(["a", "b"]);
  });
});
