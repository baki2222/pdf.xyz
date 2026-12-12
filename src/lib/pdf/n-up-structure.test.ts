import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFString,
  type PDFObject,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_N_UP_OPTIONS,
  N_UP_MARGINS,
  nUpCells,
  nUpGrid,
  nUpPdf,
  nUpSheetSize,
  orientedSheet,
  type NUpOptions,
} from "./n-up";

/**
 * Audit n-up-pdf#5 (2026-12-06): the sheets kept only the title. The author,
 * subject, keywords and document language were dropped, and so were the
 * bookmarks, though every page is still there, on a sheet. Now those four
 * come across, and each bookmark opens the SHEET its page landed on, at the
 * top-left corner of that page's cell, so Order and right to left are
 * honoured.
 *
 * Everything is read off the SAVED file.
 */

const PORTRAIT = [595, 842] as const;

interface Node {
  title: string;
  page?: number;
  named?: string;
  kids?: Node[];
}

/** Pages of the given sizes, Info, /Lang, and a hand-built outline. */
async function sourcePdf(
  sizes: readonly (readonly [number, number])[],
  outline: Node[] = [],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const size of sizes) doc.addPage([size[0], size[1]]);
  doc.setTitle("Lecture notes");
  doc.setAuthor("A. Teacher");
  doc.setSubject("Week 3");
  doc.setKeywords(["slides", "handout"]);
  doc.catalog.set(PDFName.of("Lang"), PDFString.of("bn-BD"));
  const ctx = doc.context;
  const pages = doc.getPages();
  const dests: Record<string, PDFObject> = {};
  const write = (items: Node[], parent: PDFRef): PDFRef[] => {
    const refs = items.map(() => ctx.nextRef());
    items.forEach((item, i) => {
      const dict: Record<string, unknown> = {
        Title: PDFHexString.fromText(item.title),
        Parent: parent,
      };
      if (i > 0) dict.Prev = refs[i - 1];
      if (i < items.length - 1) dict.Next = refs[i + 1];
      if (item.page !== undefined && item.named) {
        dests[item.named] = ctx.obj([pages[item.page]!.ref, PDFName.of("Fit")]);
        dict.Dest = PDFName.of(item.named);
      } else if (item.page !== undefined) {
        dict.Dest = [pages[item.page]!.ref, PDFName.of("Fit")];
      }
      if (item.kids?.length) {
        const kids = write(item.kids, refs[i]!);
        dict.First = kids[0];
        dict.Last = kids[kids.length - 1];
        dict.Count = kids.length;
      }
      ctx.assign(refs[i]!, ctx.obj(dict as never));
    });
    return refs;
  };
  if (outline.length > 0) {
    const root = ctx.nextRef();
    const top = write(outline, root);
    ctx.assign(
      root,
      ctx.obj({
        Type: "Outlines",
        First: top[0]!,
        Last: top[top.length - 1]!,
        Count: top.length,
      }),
    );
    doc.catalog.set(PDFName.of("Outlines"), root);
    if (Object.keys(dests).length > 0) {
      doc.catalog.set(PDFName.of("Dests"), ctx.obj(dests as never));
    }
  }
  return doc.save();
}

interface ReadMark {
  title: string;
  level: number;
  sheet: number;
  view: (string | number | null)[];
}

/** The output's outline, each bookmark's sheet number and view. */
async function readOutput(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const ctx = doc.context;
  const sheetOf = new Map(doc.getPages().map((p, i) => [p.ref, i]));
  const marks: ReadMark[] = [];
  const walk = (first: PDFObject | undefined, level: number) => {
    let ref = first;
    for (let guard = 0; ref && guard < 1000; guard += 1) {
      const item = ctx.lookup(ref, PDFDict);
      // A named destination (a PDFName) is not resolved: it reads as -1.
      const raw = item.lookup(PDFName.of("Dest"));
      const dest = raw instanceof PDFArray ? raw : undefined;
      const title = item.lookup(PDFName.of("Title"));
      marks.push({
        title:
          title instanceof PDFHexString || title instanceof PDFString
            ? title.decodeText()
            : "",
        level,
        sheet: dest ? (sheetOf.get(dest.get(0) as PDFRef) ?? -1) : -1,
        view: (dest?.asArray().slice(1) ?? []).map((v) => {
          const r = ctx.lookup(v);
          if (r instanceof PDFNumber)
            return Math.round(r.asNumber() * 100) / 100;
          if (r instanceof PDFName) return r.decodeText();
          return null;
        }),
      });
      walk(item.get(PDFName.of("First")), level + 1);
      ref = item.get(PDFName.of("Next"));
    }
  };
  const root = doc.catalog.lookupMaybe(PDFName.of("Outlines"), PDFDict);
  walk(root?.get(PDFName.of("First")), 1);
  const lang = doc.catalog.lookup(PDFName.of("Lang"));
  return {
    marks,
    author: doc.getAuthor(),
    subject: doc.getSubject(),
    keywords: doc.getKeywords(),
    title: doc.getTitle(),
    lang:
      lang instanceof PDFString || lang instanceof PDFHexString
        ? lang.decodeText()
        : undefined,
    sheets: doc.getPageCount(),
    width: Math.round(doc.getPage(0).getWidth()),
    height: Math.round(doc.getPage(0).getHeight()),
  };
}

const options = (over: Partial<NUpOptions>): NUpOptions => ({
  ...DEFAULT_N_UP_OPTIONS,
  ...over,
});

/** Where the engine's cell `slot` sits on a sheet laid out with `o`. */
function cellTopLeft(o: NUpOptions, landscape: boolean, slot: number) {
  const sheet = orientedSheet(
    nUpSheetSize(o.sheet, { width: 595, height: 842 }),
    landscape,
  );
  const margin = N_UP_MARGINS.find((m) => m.id === o.margin)!.points;
  const cell = nUpCells(
    sheet,
    nUpGrid(o.perSheet, landscape),
    o.order,
    margin,
    o.rtl,
  )[slot]!;
  return [
    "XYZ",
    Math.round(cell.x * 100) / 100,
    Math.round((cell.y + cell.height) * 100) / 100,
    null,
  ];
}

const TEN_PORTRAIT = Array.from({ length: 10 }, () => PORTRAIT);
const OUTLINE: Node[] = [
  { title: "Intro", page: 0 },
  {
    title: "Part one",
    page: 3,
    kids: [
      { title: "Section 1.1", page: 4 },
      { title: "Section 1.2", page: 5, named: "sec12" },
    ],
  },
  { title: "Appendix", page: 9 },
];

describe("Multiple Pages per Sheet keeps the document's details (audit n-up-pdf#5)", () => {
  it("POSITIVE CONTROL: the reader sees the source's details and outline", async () => {
    const src = await readOutput(await sourcePdf(TEN_PORTRAIT, OUTLINE));
    expect(src.author).toBe("A. Teacher");
    expect(src.lang).toBe("bn-BD");
    expect(src.marks.map((m) => [m.title, m.level, m.sheet])).toEqual([
      ["Intro", 1, 0],
      ["Part one", 1, 3],
      ["Section 1.1", 2, 4],
      ["Section 1.2", 2, -1], // named: the reader does not resolve names
      ["Appendix", 1, 9],
    ]);
  });

  it("carries the title, author, subject, keywords and language", async () => {
    const o = options({ perSheet: 4 });
    const out = await readOutput(
      (await nUpPdf(await sourcePdf(TEN_PORTRAIT), o)).bytes,
    );
    expect(out.title).toBe("Lecture notes");
    expect(out.author).toBe("A. Teacher");
    expect(out.subject).toBe("Week 3");
    expect(out.keywords).toBe("slides handout");
    expect(out.lang).toBe("bn-BD");
  });

  it("each bookmark opens the sheet its page is on, at the page's cell (4 per sheet, across)", async () => {
    const o = options({ perSheet: 4 });
    const result = await nUpPdf(await sourcePdf(TEN_PORTRAIT, OUTLINE), o);
    expect(result.orientation).toBe("portrait");
    const out = await readOutput(result.bytes);
    expect(out.sheets).toBe(3);
    // Source page i -> sheet floor(i / 4), cell i % 4.
    expect(out.marks).toEqual([
      { title: "Intro", level: 1, sheet: 0, view: cellTopLeft(o, false, 0) },
      { title: "Part one", level: 1, sheet: 0, view: cellTopLeft(o, false, 3) },
      {
        title: "Section 1.1",
        level: 2,
        sheet: 1,
        view: cellTopLeft(o, false, 0),
      },
      {
        title: "Section 1.2",
        level: 2,
        sheet: 1,
        view: cellTopLeft(o, false, 1),
      },
      { title: "Appendix", level: 1, sheet: 2, view: cellTopLeft(o, false, 1) },
    ]);
  });

  it("the cell follows the chosen order and right to left", async () => {
    const o = options({ perSheet: 4, order: "down", rtl: true });
    const out = await readOutput(
      (await nUpPdf(await sourcePdf(TEN_PORTRAIT, OUTLINE), o)).bytes,
    );
    const part = out.marks.find((m) => m.title === "Part one")!;
    expect(part.view).toEqual(cellTopLeft(o, false, 3));
    // Down then across, mirrored: the 4th page is bottom-LEFT, not
    // bottom-right as across-then-down puts it.
    expect(part.view).not.toEqual(
      cellTopLeft(options({ perSheet: 4 }), false, 3),
    );
    expect(part.view[1]).toBeLessThan(100);
  });

  it("a file with no outline gets none", async () => {
    const out = await readOutput(
      (await nUpPdf(await sourcePdf(TEN_PORTRAIT), options({ perSheet: 4 })))
        .bytes,
    );
    expect(out.marks).toEqual([]);
  });
});
