import { PDFDocument, PDFName, PDFString, type PDFRef } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { splitPdf } from "./engine";
import { rangesFromStarts } from "./ranges";
import {
  MAX_BOOKMARK_LEVEL,
  readOutlineBookmarks,
  readTopLevelBookmarks,
} from "./split-modes";
import { buildSplitParts } from "./split-parts";

/**
 * Audit split-pdf#7 (2026-12-06): By bookmarks cut only at TOP-LEVEL
 * bookmarks, so a book whose chapters sit under one title bookmark ("My
 * Book" > Chapter 1, 2, 3) came out as one file. A "Bookmark level" choice
 * now cuts at the bookmarks of level 1, 2 or 3; level 1 stays the default and
 * reads exactly what it always read. Every part is read back from the saved
 * files: page widths say which pages are in it.
 */

interface Node {
  title: string;
  page?: number;
  kids?: Node[];
}

/** A hand-built /Outlines tree of any depth: no engine code writes it. */
async function bookPdf(widths: number[], outline: Node[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const w of widths) doc.addPage([w, 100]);
  const ctx = doc.context;
  const pages = doc.getPages();
  const write = (items: Node[], parent: PDFRef): PDFRef[] => {
    const refs = items.map(() => ctx.nextRef());
    items.forEach((item, i) => {
      const dict: Record<string, unknown> = {
        Title: PDFString.of(item.title),
        Parent: parent,
      };
      if (i > 0) dict.Prev = refs[i - 1];
      if (i < items.length - 1) dict.Next = refs[i + 1];
      if (item.page !== undefined) {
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
  return doc.save();
}

const widthsOf = async (bytes: Uint8Array) =>
  (await PDFDocument.load(bytes))
    .getPages()
    .map((p) => Math.round(p.getWidth()));

/** One title bookmark over three chapters; chapter 2 has two sections. */
const BOOK: Node[] = [
  {
    title: "My Book",
    page: 0,
    kids: [
      { title: "Chapter 1", page: 0 },
      {
        title: "Chapter 2",
        page: 2,
        kids: [
          { title: "Section 2.1", page: 2 },
          { title: "Section 2.2", page: 3 },
        ],
      },
      { title: "Chapter 3", page: 4 },
    ],
  },
];
const WIDTHS = [101, 102, 103, 104, 105, 106];

/** What the runner does with the bookmarks of one level (split-runner.tsx). */
async function splitAtLevel(source: Uint8Array, level: number) {
  const marks = (await readOutlineBookmarks(source)).filter(
    (m) => m.level === level,
  );
  const ranges = rangesFromStarts(
    marks.map((m) => m.pageIndex),
    WIDTHS.length,
  );
  const titleAt = new Map<number, string>();
  for (const m of marks)
    if (!titleAt.has(m.pageIndex)) titleAt.set(m.pageIndex, m.title);
  const parts = buildSplitParts(
    "book",
    ranges,
    ranges.map((r) => titleAt.get(r.start)),
  );
  const files = await splitPdf(source, parts);
  return Promise.all(
    files.map(async (f) => ({ name: f.name, widths: await widthsOf(f.bytes) })),
  );
}

describe("Split PDF: bookmark level (audit split-pdf#7)", () => {
  it("reads every bookmark down to level 3, in outline order, with its level", async () => {
    const source = await bookPdf(WIDTHS, BOOK);
    expect(MAX_BOOKMARK_LEVEL).toBe(3);
    expect(await readOutlineBookmarks(source)).toEqual([
      { title: "My Book", pageIndex: 0, level: 1 },
      { title: "Chapter 1", pageIndex: 0, level: 2 },
      { title: "Chapter 2", pageIndex: 2, level: 2 },
      { title: "Section 2.1", pageIndex: 2, level: 3 },
      { title: "Section 2.2", pageIndex: 3, level: 3 },
      { title: "Chapter 3", pageIndex: 4, level: 2 },
    ]);
  });

  it("POSITIVE CONTROL: level 1 is one file, as By bookmarks always gave", async () => {
    const source = await bookPdf(WIDTHS, BOOK);
    expect(await splitAtLevel(source, 1)).toEqual([
      { name: "book-1-My Book.pdf", widths: WIDTHS },
    ]);
  });

  it("level 2 splits the book into its three chapters, each named after its chapter", async () => {
    const source = await bookPdf(WIDTHS, BOOK);
    expect(await splitAtLevel(source, 2)).toEqual([
      { name: "book-1-Chapter 1.pdf", widths: [101, 102] },
      { name: "book-2-Chapter 2.pdf", widths: [103, 104] },
      { name: "book-3-Chapter 3.pdf", widths: [105, 106] },
    ]);
  });

  it("level 3 cuts at the sections; pages before the first form a file of their own", async () => {
    const source = await bookPdf(WIDTHS, BOOK);
    expect(await splitAtLevel(source, 3)).toEqual([
      { name: "book-1-pages-1-2.pdf", widths: [101, 102] },
      { name: "book-2-Section 2.1.pdf", widths: [103] },
      { name: "book-3-Section 2.2.pdf", widths: [104, 105, 106] },
    ]);
  });

  it("level 1 reads exactly what the top-level reader read", async () => {
    const source = await bookPdf(WIDTHS, BOOK);
    const top = (await readOutlineBookmarks(source))
      .filter((m) => m.level === 1)
      .map(({ title, pageIndex }) => ({ title, pageIndex }));
    expect(top).toEqual(await readTopLevelBookmarks(source));
    expect(top.length).toBeGreaterThan(0);
  });

  it("a bookmark deeper than level 3 is not read, and a looping outline ends", async () => {
    const deep: Node[] = [
      {
        title: "L1",
        page: 0,
        kids: [
          {
            title: "L2",
            page: 1,
            kids: [{ title: "L3", page: 2, kids: [{ title: "L4", page: 3 }] }],
          },
        ],
      },
    ];
    const source = await bookPdf(WIDTHS, deep);
    expect((await readOutlineBookmarks(source)).map((m) => m.title)).toEqual([
      "L1",
      "L2",
      "L3",
    ]);
    // A child whose /Next points back at its parent must not loop forever.
    const doc = await PDFDocument.load(source);
    const root = doc.catalog.lookup(PDFName.of("Outlines")) as never as {
      get(n: PDFName): PDFRef;
    };
    const first = root.get(PDFName.of("First"));
    const l1 = doc.context.lookup(first) as never as {
      get(n: PDFName): PDFRef;
    };
    const l2 = doc.context.lookup(l1.get(PDFName.of("First"))) as never as {
      set(n: PDFName, v: PDFRef): void;
    };
    l2.set(PDFName.of("Next"), first);
    const looped = await doc.save();
    expect((await readOutlineBookmarks(looped)).length).toBeLessThan(10);
  });
});
