// @vitest-environment node
/**
 * The reader the in-image and production proofs judge an Office PDF's
 * bookmarks, links and tags with (audit wave 2 word-to-pdf#7,
 * powerpoint-to-pdf#5), against PDFs built here by pdf-lib. What LibreOffice
 * writes is the image's question; whether this reader can tell a right file
 * from a wrong one is this file's.
 */
import { PDFDocument, PDFName, PDFString, type PDFRef } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { pdfStructureVerdict, readPdfStructure } from "./structure-proof";
import { buildPdfAFixture } from "@/tests/pdfa-fixtures";
import {
  LINKED_DECK,
  SHOW_ACTIONS,
  STRUCTURED_DOC,
  expectedDeckStructure,
  expectedWordStructure,
  linkedDeckPptx,
  structuredDocx,
  structuredRtf,
} from "@/tests/office-structure-fixtures";
import JSZip from "jszip";

interface Parts {
  /** Leave one part of the structure out, or spoil it. */
  without?: "bookmarks" | "web" | "jump" | "tags" | "nesting" | "marked";
  tagged?: boolean;
  pdfa?: boolean;
}

/** A PDF shaped like LibreOffice's export of `structuredDocx`. */
async function wordPdf({
  without,
  tagged,
  pdfa,
}: Parts = {}): Promise<Uint8Array> {
  const doc = pdfa
    ? await PDFDocument.load(await buildPdfAFixture())
    : await PDFDocument.create();
  while (doc.getPageCount() < 2) doc.addPage([200, 200]);
  const { context } = doc;
  const dest = (page: number) => [doc.getPage(page).ref, PDFName.of("Fit")];
  const pageOf = (i: number) => (i === STRUCTURED_DOC.linksToHeading ? 1 : 0);
  if (without !== "bookmarks") {
    const root = context.nextRef();
    const refs = STRUCTURED_DOC.headings.map(() => context.nextRef());
    const depths = STRUCTURED_DOC.headings.map((h) =>
      without === "nesting" ? 1 : h.level,
    );
    const childrenOf = (at: number): number[] => {
      const base = at < 0 ? 0 : depths[at]!;
      const out: number[] = [];
      for (let i = at + 1; i < depths.length && depths[i]! > base; i += 1)
        if (depths[i] === base + 1) out.push(i);
      return out;
    };
    const siblings = (list: number[]) =>
      list.length ? { First: refs[list[0]!]!, Last: refs[list.at(-1)!]! } : {};
    const link = (list: number[], parent: PDFRef) =>
      list.forEach((i, n) => {
        const kids = childrenOf(i);
        context.assign(
          refs[i]!,
          context.obj({
            Title: PDFString.of(STRUCTURED_DOC.headings[i]!.text),
            Parent: parent,
            Dest: dest(pageOf(i)),
            ...siblings(kids),
            ...(list[n + 1] !== undefined ? { Next: refs[list[n + 1]!]! } : {}),
          }),
        );
        link(kids, refs[i]!);
      });
    const top = childrenOf(-1);
    link(top, root);
    context.assign(root, context.obj({ Type: "Outlines", ...siblings(top) }));
    doc.catalog.set(PDFName.of("Outlines"), root);
  }
  const annots = [
    ...(without === "web"
      ? []
      : [
          {
            Type: "Annot",
            Subtype: "Link",
            A: { S: "URI", URI: PDFString.of(STRUCTURED_DOC.link) },
          },
        ]),
    ...(without === "jump"
      ? []
      : [{ Type: "Annot", Subtype: "Link", Dest: dest(1) }]),
  ];
  doc
    .getPage(0)
    .node.set(
      PDFName.of("Annots"),
      context.obj(annots.map((a) => context.register(context.obj(a)))),
    );
  if (tagged && without !== "tags") {
    const element = (S: string, K?: PDFRef[]) =>
      context.register(context.obj({ S, ...(K ? { K } : {}) }));
    const kids = ["H1", "H2", "H3", "Link", "Standard"].map((t) => element(t));
    doc.catalog.set(
      PDFName.of("StructTreeRoot"),
      context.obj({ Type: "StructTreeRoot", K: [element("Document", kids)] }),
    );
    if (without !== "marked")
      doc.catalog.set(PDFName.of("MarkInfo"), context.obj({ Marked: true }));
  }
  return doc.save();
}

describe("pdfStructureVerdict", () => {
  it("passes a file with every part, for each PDF type", async () => {
    for (const [type, parts] of [
      [null, {}],
      ["tagged", { tagged: true }],
      ["pdfa-2b", { tagged: true, pdfa: true }],
    ] as const) {
      const verdict = await pdfStructureVerdict(
        await wordPdf(parts),
        expectedWordStructure(type),
      );
      expect(verdict, String(type)).toMatchObject({ ok: true });
    }
  });

  it("fails a file missing any one part, naming it", async () => {
    for (const [without, says] of [
      ["bookmarks", /bookmarks \[\]/],
      ["nesting", /bookmarks \[\[1,"Harbour report"\],\[1,/],
      ["web", /web links \[\]/],
      ["jump", /links to a page \[\]/],
      ["tags", /not tagged/],
      ["marked", /not tagged/],
    ] as const) {
      const verdict = await pdfStructureVerdict(
        await wordPdf({ without, tagged: true }),
        expectedWordStructure("tagged"),
      );
      expect(verdict.ok, without).toBe(false);
      expect(verdict.detail, without).toMatch(says);
    }
  });

  it("fails both ways round: an option ignored, and one nobody asked for", async () => {
    const plain = await wordPdf();
    const tagged = await wordPdf({ tagged: true });
    const against = async (
      pdf: Uint8Array,
      type: "tagged" | "pdfa-2b" | null,
    ) => (await pdfStructureVerdict(pdf, expectedWordStructure(type))).detail;
    expect(await against(plain, "tagged")).toMatch(/not tagged/);
    expect(await against(tagged, null)).toMatch(/tagged, and should not be/);
    expect(await against(tagged, "pdfa-2b")).toMatch(/does not declare/);
  });
});

describe("the fixtures hold what the expectations name", () => {
  it("the .docx and the .rtf carry every heading, level and link", async () => {
    const zip = await JSZip.loadAsync(await structuredDocx());
    const xml = await zip.file("word/document.xml")!.async("string");
    const rels = await zip
      .file("word/_rels/document.xml.rels")!
      .async("string");
    const rtf = new TextDecoder().decode(structuredRtf());
    for (const h of STRUCTURED_DOC.headings) {
      expect(xml).toContain(`<w:pStyle w:val="Heading${h.level}"/>`);
      expect(xml).toContain(h.text);
      expect(rtf).toContain(`\\outlinelevel${h.level - 1}`);
      expect(rtf).toContain(h.text);
    }
    expect(rels).toContain(STRUCTURED_DOC.link);
    expect(rtf).toContain(`HYPERLINK "${STRUCTURED_DOC.link}"`);
  });

  it("the deck carries every title, the web link and the jump", async () => {
    const zip = await JSZip.loadAsync(await linkedDeckPptx());
    for (const [i, title] of LINKED_DECK.titles.entries())
      expect(
        await zip.file(`ppt/slides/slide${i + 1}.xml`)!.async("string"),
      ).toContain(title);
    const rels = await zip
      .file("ppt/slides/_rels/slide1.xml.rels")!
      .async("string");
    expect(rels).toContain(LINKED_DECK.link);
    expect(rels).toContain(`slide${LINKED_DECK.linksToSlide + 1}.xml`);
    expect(expectedDeckStructure().bookmarks).toHaveLength(3);
  });

  it("the link-loss fixtures differ from the good ones only where they say", async () => {
    const part = async (bytes: Uint8Array, name: string) =>
      (await JSZip.loadAsync(bytes)).file(name)!.async("string");
    const unstyled = await part(
      await structuredDocx({ linkStyle: false }),
      "word/document.xml",
    );
    expect(unstyled).not.toContain("w:rStyle");
    expect(unstyled.match(/<w:hyperlink /g)).toHaveLength(2);
    const shaped = await structuredDocx({ shapeLink: true });
    expect(await part(shaped, "word/document.xml")).toMatch(
      /<wp:docPr [^>]*><a:hlinkClick [^>]*r:id="rId3"\/>/,
    );
    expect(await part(shaped, "word/_rels/document.xml.rels")).toContain(
      `Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${STRUCTURED_DOC.shapeLink}"`,
    );
    const top = await part(
      await structuredDocx({ topLink: true }),
      "word/document.xml",
    );
    expect(top).toMatch(
      /<w:hyperlink w:anchor="_top"[^>]*><w:r><w:rPr><w:rStyle w:val="Hyperlink"\/>/,
    );
    expect(top).not.toContain('w:name="_top"');
    expect(top.match(/<w:hyperlink /g)).toHaveLength(3);
    const slide = "ppt/slides/slide2.xml";
    expect(await part(await linkedDeckPptx({ hidden: 1 }), slide)).toContain(
      'show="0"',
    );
    expect(await part(await linkedDeckPptx(), slide)).not.toContain("show=");
    const actions = await part(
      await linkedDeckPptx({ showActions: true }),
      "ppt/slides/slide1.xml",
    );
    for (const { jump } of SHOW_ACTIONS)
      expect(actions).toContain(`?jump=${jump}"`);
  });

  it("readPdfStructure ends on an outline that points at itself", async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    const ref = doc.context.nextRef();
    doc.context.assign(
      ref,
      doc.context.obj({ Title: PDFString.of("loop"), Next: ref }),
    );
    doc.catalog.set(PDFName.of("Outlines"), doc.context.obj({ First: ref }));
    expect(
      (await readPdfStructure(await doc.save())).bookmarks.length,
    ).toBeGreaterThan(0);
  });
});
