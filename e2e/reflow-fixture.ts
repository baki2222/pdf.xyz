/**
 * A four-page guide that has what PDF to Markdown, HTML and EPUB must read:
 * a running header and footer, two sizes of heading, a sentence that runs
 * over a page break, a word broken at a line end, bold and italic, both
 * kinds of list, a table, web links and links inside the document, two
 * pictures and a logo on every page. Its hostile strings try to be markup in
 * every field a PDF has.
 */
import {
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFString,
  StandardFonts,
  rgb,
  type PDFFont,
  type PDFPage,
  type PDFRef,
} from "pdf-lib";
import { encodePng } from "../src/lib/pdf/extract-images";
import { drawRasterImage, embedRasterImage } from "../src/lib/pdf/raster-image";

export const HOSTILE_LINE =
  "<script>alert(1)</script> & \"double\" 'single' &lt;b&gt; <img src=x onerror=alert(2)>";
export const HOSTILE_TITLE = 'Guide </title><script>alert("t")</script>';
export const HOSTILE_BOOKMARK = 'Tools" onclick="alert(3)"><b>&amp;';
export const HOSTILE_LINK =
  'https://example.com/?q="><script>alert(4)</script>';

export interface GuideOptions {
  bookmarks?: boolean;
  hostile?: boolean;
  /** Draw no text at all: a scan. */
  scan?: boolean;
}

/** A small picture no two of whose rows are alike. */
export function gradientPng(size: number, blue: number): Uint8Array {
  const pixels = new Uint8Array(size * size * 3);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++)
      pixels.set(
        [(x * 255) / size, (y * 255) / size, blue].map(Math.floor),
        (y * size + x) * 3,
      );
  return encodePng(size, size, "rgb8", pixels);
}

const SIZE = 11;
const PITCH = 14;

export async function guidePdf({
  bookmarks = false,
  hostile = false,
  scan = false,
}: GuideOptions = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  const fixed = new Date("2026-01-02T03:04:05Z");
  doc.setCreationDate(fixed);
  doc.setModificationDate(fixed);
  doc.setTitle(hostile ? HOSTILE_TITLE : "Harbour Field Guide");
  doc.setAuthor("Ada Marsh");
  doc.catalog.set(PDFName.of("Lang"), PDFString.of("en_gb"));
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const italic = await doc.embedFont(StandardFonts.HelveticaOblique);
  const chart = await embedRasterImage(doc, gradientPng(96, 40), "png");
  const photo = await embedRasterImage(doc, gradientPng(64, 200), "png");
  const logo = await embedRasterImage(doc, gradientPng(32, 120), "png");

  const pages = Array.from({ length: 4 }, () => doc.addPage([612, 792]));
  const line = (page: PDFPage, y: number, ...parts: [string, PDFFont?][]) => {
    let x = 72;
    for (const [text, font = regular] of parts) {
      if (!scan) page.drawText(text, { x, y, size: SIZE, font });
      x += font.widthOfTextAtSize(text, SIZE);
    }
  };
  const heading = (page: PDFPage, y: number, text: string, size: number) =>
    scan || page.drawText(text, { x: 72, y, size, font: bold });
  const lead = (text: string) => regular.widthOfTextAtSize(text, SIZE);
  const annotations = new Map<PDFPage, PDFRef[]>();
  const link = (
    page: PDFPage,
    y: number,
    before: string,
    text: string,
    entry: Record<string, unknown>,
  ) => {
    const x = 72 + lead(before);
    const ref = doc.context.register(
      doc.context.obj({
        Type: "Annot",
        Subtype: "Link",
        Rect: [x, y - 3, x + lead(text), y + SIZE],
        Border: [0, 0, 0],
        ...entry,
      } as Parameters<typeof doc.context.obj>[0] & object),
    );
    annotations.set(page, [...(annotations.get(page) ?? []), ref]);
  };
  const web = (url: string) => ({
    A: { Type: "Action", S: "URI", URI: PDFString.of(url) },
  });

  for (const [i, page] of pages.entries()) {
    if (!scan) {
      page.drawText("Harbour Field Guide", {
        x: 72,
        y: 760,
        size: 9,
        font: regular,
      });
      page.drawText(`Page ${i + 1} of 4`, {
        x: 280,
        y: 30,
        size: 9,
        font: regular,
      });
    }
    await drawRasterImage(page, logo, {
      x: 500,
      y: 745,
      width: 30,
      height: 30,
    });
  }
  const [one, two, three, four] = pages as [PDFPage, PDFPage, PDFPage, PDFPage];

  heading(one, 700, "Harbour Work", 24);
  line(one, 660, [
    "Read this guide before you go out on the water, and keep a copy in",
  ]);
  line(
    one,
    660 - PITCH,
    ["the wheelhouse. It holds "],
    ["short rules", bold],
    [" for the crew and one exam-"],
  );
  line(
    one,
    660 - 2 * PITCH,
    ["ple of each form that the "],
    ["harbour master", italic],
    [" asks for."],
  );
  line(one, 600, [
    "See the tide tables online or go to the last part of this guide.",
  ]);
  link(
    one,
    600,
    "See the ",
    "tide tables",
    web("https://example.com/tides?day=1&zone=a"),
  );
  link(one, 600, "See the tide tables online or go to the ", "last part", {
    Dest: [four.ref, "XYZ", 72, 715, null],
  });
  await drawRasterImage(one, chart, { x: 72, y: 420, width: 144, height: 144 });
  line(one, 390, ["Figure 1 shows the depth of the inner basin at low water."]);
  if (hostile) {
    line(one, 350, [HOSTILE_LINE]);
    line(one, 320, ["A trap and a quoted address stand here."]);
    link(one, 320, "A ", "trap", web("javascript:alert(5)"));
    link(one, 320, "A trap and a ", "quoted address", web(HOSTILE_LINK));
  }

  heading(two, 700, "Tools", 18);
  line(two, 665, [
    "Every boat carries the things in this list, stowed where all can reach.",
  ]);
  line(two, 640, ["\u2022 A bucket and a line of ten metres"]);
  line(two, 640 - PITCH, ["\u2022 A lamp with fresh batteries"]);
  line(two, 600, ["3. Check the fuel."]);
  line(two, 600 - PITCH, ["4. Check the radio."]);
  // A list line that is a link from its number on, as in a contents page.
  link(two, 600, "", "3. Check the fuel.", {
    Dest: [three.ref, "XYZ", 72, 670, null],
  });
  if (!scan)
    [
      ["Boat", "Length", "Crew"],
      ["Tern", "9 m", "3"],
      ["Gull", "12 m", "5"],
      ["Skua", "15 m", "6"],
    ].forEach((row, r) =>
      row.forEach((cell, c) =>
        two.drawText(cell, {
          x: 72 + c * 150,
          y: 540 - r * 20,
          size: SIZE,
          font: r ? regular : bold,
        }),
      ),
    );
  line(two, 430, [
    "The skipper signs the log at the end of each trip and hands it to the",
  ]);
  line(two, 430 - PITCH, [
    "harbour office, where it is kept for one year and then moved to the",
  ]);

  line(three, 700, ["town archive. A copy stays on board."]);
  heading(three, 650, "Safety", 18);
  line(three, 615, [
    "Wear a jacket on deck. The picture shows how the straps are closed, and",
  ]);
  line(three, 615 - PITCH, [
    "the crew checks each other before the boat leaves.",
  ]);
  await drawRasterImage(three, photo, {
    x: 72,
    y: 430,
    width: 130,
    height: 130,
  });

  heading(four, 700, "Forms", 18);
  line(four, 665, [
    "All forms are at the office. Go back to the list of tools if you need it.",
  ]);
  // To the end of the sentence that began on the page before.
  link(four, 665, "All forms are at the ", "office", {
    Dest: [three.ref, "XYZ", 72, 712, null],
  });
  link(
    four,
    665,
    "All forms are at the office. Go back to the ",
    "list of tools",
    {
      Dest: [two.ref, "XYZ", 72, 715, null],
    },
  );

  for (const [page, refs] of annotations)
    if (!scan) page.node.set(PDFName.of("Annots"), doc.context.obj(refs));

  if (bookmarks) {
    const items: [string, PDFPage, number][] = [
      ["Welcome aboard", one, 730],
      [hostile ? HOSTILE_BOOKMARK : "What to carry", two, 730],
      ["Staying safe", three, 670],
      ["Paperwork", four, 730],
    ];
    const root = doc.context.nextRef();
    const refs = items.map(() => doc.context.nextRef());
    items.forEach(([title, page, y], i) =>
      doc.context.assign(
        refs[i]!,
        doc.context.obj({
          Title: PDFHexString.fromText(title),
          Parent: root,
          Dest: [page.ref, "XYZ", 72, y, null],
          ...(i ? { Prev: refs[i - 1]! } : {}),
          ...(i < items.length - 1 ? { Next: refs[i + 1]! } : {}),
        }),
      ),
    );
    doc.context.assign(
      root,
      doc.context.obj({
        Type: "Outlines",
        First: refs[0]!,
        Last: refs.at(-1)!,
        Count: items.length,
      }),
    );
    doc.catalog.set(PDFName.of("Outlines"), root);
  }
  one.drawLine({
    start: { x: 72, y: 60 },
    end: { x: 540, y: 60 },
    thickness: 0.5,
    color: rgb(0, 0, 0),
  });
  return doc.save({ useObjectStreams: false });
}
