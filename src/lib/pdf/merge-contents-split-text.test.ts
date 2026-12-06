// @native-canvas
import { describe, expect, it } from "vitest";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRef,
  PDFString,
  PDFHexString,
  StandardFonts,
} from "pdf-lib";
import { mergePdfs } from "./engine";
import { sortMergeItems } from "./merge-order";
import { parsePageList } from "./ranges";
import { buildSplitParts } from "./split-parts";
import { planTextSplit } from "./split-text";
import { extractPdfText, type PdfTextReader } from "./text";
import { splitPdf } from "./split-modes";

/**
 * Merge PDF's contents page and Split PDF's "By text". Every assertion
 * re-opens the OUTPUT: the contents page's text through pdf.js, its links'
 * `/Dest` through the page tree, and each split part's pages by width (unique
 * per page of a fixture).
 */

const legacy: PdfTextReader = async () =>
  (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as Awaited<
    ReturnType<PdfTextReader>
  >;

async function makePdf(
  widths: number[],
  bookmarkFirstPage?: string,
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const w of widths) doc.addPage([w, 400]);
  if (bookmarkFirstPage) {
    const ctx = doc.context;
    const root = ctx.nextRef();
    const item = ctx.nextRef();
    ctx.assign(
      item,
      ctx.obj({
        Title: PDFString.of(bookmarkFirstPage),
        Parent: root,
        Dest: [doc.getPage(0).ref, PDFName.of("Fit")],
      }),
    );
    ctx.assign(
      root,
      ctx.obj({ Type: "Outlines", First: item, Last: item, Count: 1 }),
    );
    doc.catalog.set(PDFName.of("Outlines"), root);
  }
  return doc.save();
}

async function widths(bytes: Uint8Array): Promise<number[]> {
  const doc = await PDFDocument.load(bytes);
  return doc.getPages().map((p) => Math.round(p.getSize().width));
}

/** Each Link on `pageIndex`: the 0-based page its /Dest opens. */
async function linkTargets(
  bytes: Uint8Array,
  pageIndex: number,
): Promise<number[]> {
  const doc = await PDFDocument.load(bytes);
  const index = new Map(doc.getPages().map((p, i) => [p.ref.toString(), i]));
  const annots = doc
    .getPage(pageIndex)
    .node.lookupMaybe(PDFName.of("Annots"), PDFArray);
  return (annots?.asArray() ?? []).map((ref) => {
    const a = doc.context.lookup(ref) as PDFDict;
    expect(a.get(PDFName.of("Subtype"))).toBe(PDFName.of("Link"));
    const dest = a.lookup(PDFName.of("Dest"), PDFArray);
    const head = dest.get(0);
    return head instanceof PDFRef ? (index.get(head.toString()) ?? -1) : -2;
  });
}

/** Top-level bookmarks: title → 0-based output page. */
async function outline(bytes: Uint8Array): Promise<[string, number][]> {
  const doc = await PDFDocument.load(bytes);
  const ctx = doc.context;
  const index = new Map(doc.getPages().map((p, i) => [p.ref.toString(), i]));
  const out: [string, number][] = [];
  const walk = (first: unknown) => {
    let cur = first instanceof PDFRef ? ctx.lookup(first) : undefined;
    while (cur instanceof PDFDict) {
      const t = ctx.lookup(cur.get(PDFName.of("Title")));
      const dest = ctx.lookup(cur.get(PDFName.of("Dest")));
      const head = dest instanceof PDFArray ? dest.get(0) : undefined;
      out.push([
        t instanceof PDFString || t instanceof PDFHexString
          ? t.decodeText()
          : "",
        head instanceof PDFRef ? (index.get(head.toString()) ?? -1) : -2,
      ]);
      walk(cur.get(PDFName.of("First")));
      const next = cur.get(PDFName.of("Next"));
      cur = next instanceof PDFRef ? ctx.lookup(next) : undefined;
    }
  };
  const root = doc.catalog.lookupMaybe(PDFName.of("Outlines"), PDFDict);
  if (root) walk(root.get(PDFName.of("First")));
  return out;
}

describe("merge: contents page", () => {
  it("lists each file at its start page, after sort and page selection, every line a link", async () => {
    const files = [
      { name: "b-report.pdf", seq: 0, bytes: await makePdf([21, 22]) },
      {
        name: "a-intro.pdf",
        seq: 1,
        bytes: await makePdf([11, 12, 13], "Intro own bookmark"),
      },
      { name: "c-final.pdf", seq: 2, bytes: await makePdf([31]) },
    ];
    const sorted = sortMergeItems(files, "name-asc");
    expect(sorted.map((f) => f.name)).toEqual([
      "a-intro.pdf",
      "b-report.pdf",
      "c-final.pdf",
    ]);
    const titles = sorted.map((f) => f.name.replace(/\.pdf$/, ""));
    const out = await mergePdfs(
      sorted.map((f) => f.bytes),
      {
        // a-intro: pages 1 and 3 only.
        pages: [parsePageList("1,3", 3), undefined, undefined],
        fileBookmarks: titles,
        contentsPage: titles,
      },
    );
    // One contents page in front, then the selected pages in sorted order.
    expect((await widths(out)).slice(1)).toEqual([11, 13, 21, 22, 31]);

    const { pages } = await extractPdfText(out, legacy);
    const toc = pages[0]!.text.replace(/[ .]{3,}/g, " … ");
    expect(toc).toMatch(/Contents/);
    expect(toc).toMatch(/a-intro … 2/);
    expect(toc).toMatch(/b-report … 4/);
    expect(toc).toMatch(/c-final … 6/);

    // Each link opens the page its line names (0-based: 1, 3, 5).
    expect(await linkTargets(out, 0)).toEqual([1, 3, 5]);

    // Bookmarks follow the pages, shifted by the contents page.
    expect(await outline(out)).toEqual([
      ["a-intro", 1],
      ["Intro own bookmark", 1],
      ["b-report", 3],
      ["c-final", 5],
    ]);
  });

  it("without the option no page is added (control)", async () => {
    const a = await makePdf([11, 12]);
    const b = await makePdf([21]);
    expect(await widths(await mergePdfs([a, b]))).toEqual([11, 12, 21]);
    const withToc = await mergePdfs([a, b], { contentsPage: ["a", "b"] });
    expect(await widths(withToc)).toEqual([300, 11, 12, 21]);
  });

  it("runs onto more contents pages when the list is long, and numbers count them all", async () => {
    const one = await makePdf([50]);
    const n = 60;
    const titles = Array.from({ length: n }, (_, i) => `file ${i + 1}`);
    const out = await mergePdfs(
      titles.map(() => one),
      { contentsPage: titles },
    );
    const doc = await PDFDocument.load(out);
    const tocPages = doc.getPageCount() - n;
    expect(tocPages).toBeGreaterThan(1);
    const all: number[] = [];
    for (let p = 0; p < tocPages; p++) all.push(...(await linkTargets(out, p)));
    expect(all).toEqual(titles.map((_, i) => tocPages + i));
    const { pages } = await extractPdfText(out, legacy);
    expect(pages[tocPages - 1]!.text.replace(/[ .]{3,}/g, " … ")).toContain(
      `file ${n} … ${tocPages + n}`,
    );
  });
});

describe("merge: contents page with a blank page after odd files (review of audit merge-pdf#3)", () => {
  // Odd/even was once worked out before the contents were put in front, so
  // one contents page moved every file onto the BACK of a sheet: 3/2/1-page
  // files started on pages 2 and 6. The contents block is now made even.
  it("keeps every file's first page on the front of a sheet (an even 0-based index)", async () => {
    let contents = -1;
    let blanks = -1;
    const out = await mergePdfs(
      [
        await makePdf([11, 12, 13]),
        await makePdf([21, 22]),
        await makePdf([31]),
      ],
      {
        contentsPage: ["a", "b", "c"],
        blankAfterOdd: true,
        onContentsPages: (n) => {
          contents = n;
        },
        onBlankPages: (n) => {
          blanks = n;
        },
      },
    );
    const w = await widths(out);
    const firsts = [11, 21, 31].map((x) => w.indexOf(x));
    expect(
      firsts.every((i) => i % 2 === 0),
      `widths ${w}`,
    ).toBe(true);
    // The re-count the receipt makes: own pages + contents + blanks.
    expect(contents + blanks + 6).toBe(w.length);
    expect(contents).toBe(1);
    // The pad after the contents page is blank, and the numbers count it.
    const doc = await PDFDocument.load(out);
    expect(doc.getPage(1).node.Contents()).toBeUndefined();
    expect(await linkTargets(out, 0)).toEqual(firsts);
    const { pages } = await extractPdfText(out, legacy);
    const toc = pages[0]!.text.replace(/[ .]{3,}/g, " … ");
    expect(toc).toMatch(new RegExp(`a … ${firsts[0]! + 1}`));
    expect(toc).toMatch(new RegExp(`b … ${firsts[1]! + 1}`));
    expect(toc).toMatch(new RegExp(`c … ${firsts[2]! + 1}`));
  });

  it("without the blank option, one contents page gets no pad (control)", async () => {
    const out = await mergePdfs([await makePdf([11]), await makePdf([21])], {
      contentsPage: ["a", "b"],
    });
    expect(await widths(out)).toEqual([300, 11, 21]);
  });
});

async function textPdf(pages: string[][]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  pages.forEach((lines, i) => {
    const page = doc.addPage([100 + i, 400]);
    lines.forEach((line, k) =>
      page.drawText(line, { x: 20, y: 360 - k * 20, size: 12, font }),
    );
  });
  return doc.save();
}

describe("merge: each file's name at the foot of its pages (audit merge-pdf#6)", () => {
  // Exhibit bundles, homework packs, statement bundles: a printed page has
  // to say which file it came from.
  it("prints a file's name on each of its pages, and none on a blank pad", async () => {
    const out = await mergePdfs(
      [await makePdf([300, 310]), await makePdf([320])],
      {
        fileNames: ["exhibit-a", "statement 2026-10"],
        blankAfterOdd: true,
      },
    );
    const { pages } = await extractPdfText(out, legacy);
    expect(pages.map((p) => p.text.trim())).toEqual([
      "exhibit-a",
      "exhibit-a",
      "statement 2026-10",
    ]);
    // The first file (two pages) needs no pad and the second is last. Here
    // the first file has one page, so a pad follows it, and stays blank.
    const padded = await mergePdfs(
      [await makePdf([300]), await makePdf([310])],
      { fileNames: ["one", "two"], blankAfterOdd: true },
    );
    const read = await extractPdfText(padded, legacy);
    expect(read.pages.map((p) => p.text.trim())).toEqual(["one", "", "two"]);
  });

  it("puts it at the bottom left of the page as a reader sees it", async () => {
    const out = await mergePdfs([await makePdf([300])], {
      fileNames: ["exhibit-a"],
    });
    const lib = await legacy();
    const doc = await lib.getDocument({ data: out.slice(), verbosity: 0 })
      .promise;
    const page = await doc.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    const items = (await page.getTextContent()).items.filter(
      (i) => "str" in i && i.str === "exhibit-a",
    ) as { transform: number[] }[];
    expect(items).toHaveLength(1);
    const [x, y] = viewport.convertToViewportPoint(
      items[0]!.transform[4]!,
      items[0]!.transform[5]!,
    );
    expect(x).toBeLessThan(60);
    expect(y).toBeGreaterThan(viewport.height - 40);
  });

  it("shortens a name too long for the page rather than running off it", async () => {
    const long = "a very long exhibit name ".repeat(12).trim();
    const out = await mergePdfs([await makePdf([200])], {
      fileNames: [long],
    });
    const { pages } = await extractPdfText(out, legacy);
    const text = pages[0]!.text.trim();
    expect(text.endsWith("…")).toBe(true);
    expect(text.length).toBeLessThan(long.length);
  });

  it("never fails the merge on a name no one font can draw: mixed scripts and an emoji", async () => {
    // Review of audit merge-pdf#6: every name went into ONE font, so a
    // Bengali name beside a Chinese one, or an emoji, failed the whole merge
    // with a message about "text" the visitor never typed.
    const out = await mergePdfs(
      [await makePdf([300]), await makePdf([310]), await makePdf([320])],
      { fileNames: ["বাংলা", "中文", "report 😀"] },
    );
    const { pages } = await extractPdfText(out, legacy);
    const text = pages.map((p) => p.text.replace(/\s+/g, " ").trim());
    expect(text[0]).toMatch(/\p{Script=Bengali}/u);
    expect(text[1]).toBe("中文");
    // The emoji cannot be drawn; the rest of the name still is.
    expect(text[2]).toBe("report");
  });

  it("without the option nothing is printed (control)", async () => {
    const out = await mergePdfs([await makePdf([300])]);
    const { pages } = await extractPdfText(out, legacy);
    expect(pages[0]!.text.trim()).toBe("");
  });
});

describe("split: by text", () => {
  const PAGES = [
    ["Cover letter"],
    ["Invoice 001", "Statement of", "account"],
    ["details continue"],
    ["INVOICE 002"],
    [], // no text layer
    ["invoice 003"],
  ];

  it("starts a file at every page containing the phrase; earlier pages are their own file", async () => {
    const bytes = await textPdf(PAGES);
    const { pages } = await extractPdfText(bytes, legacy);
    const plan = planTextSplit(pages, "invoice", false);
    expect(plan.matched).toEqual([1, 3, 5]);
    expect(plan.noText).toEqual([5]);
    const parts = buildSplitParts("doc", plan.ranges);
    const files = await splitPdf(bytes, parts);
    expect(await Promise.all(files.map((f) => widths(f.bytes)))).toEqual([
      [100],
      [101, 102],
      [103, 104],
      [105],
    ]);
  });

  it("match case narrows it, and a phrase broken across lines still matches", async () => {
    const bytes = await textPdf(PAGES);
    const { pages } = await extractPdfText(bytes, legacy);
    expect(planTextSplit(pages, "Invoice", true).matched).toEqual([1]);
    expect(planTextSplit(pages, "INVOICE", true).matched).toEqual([3]);
    expect(planTextSplit(pages, "statement of account", false).matched).toEqual(
      [1],
    );
    expect(planTextSplit(pages, "nowhere", false).ranges).toEqual([]);
    expect(planTextSplit(pages, "  ", false).matched).toEqual([]);
  });
});
