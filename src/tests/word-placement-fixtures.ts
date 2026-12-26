/**
 * Pages whose arrangement matters, for PDF to Word's placement (wave 10,
 * 2026-12-26): a letter, an invoice, a CV, a form, a report, a justified book
 * chapter, a turned page and a Bengali letter. Invented words. Each
 * is drawn with the PDF standard fonts, or an embedded one for the script
 * those lack, so the place of every word is known to the point.
 *
 * Read by `docx-placement.engine.test.ts`, and by the measurement in the
 * desktop Word that the lane's report holds.
 */
import { degrees, PDFDocument, type PDFFont, type PDFPage } from "pdf-lib";
import { drawRasterImage, embedRasterImage } from "@/lib/pdf/raster-image";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";
import { encodePngImage } from "@/lib/workers/pdf-office-export/png-encode";

interface Fonts {
  r: PDFFont;
  b: PDFFont;
}

const LETTER_SIZE = [612, 792] as const;
const A4 = [595.28, 841.89] as const;

/** Greedy lines of `text` no wider than `width`. */
function wrap(text: string, font: PDFFont, size: number, width: number) {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(" ")) {
    const next = line ? `${line} ${word}` : word;
    if (line && font.widthOfTextAtSize(next, size) > width) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  lines.push(line);
  return lines;
}

/** A page written top down, `y` the next baseline from the top. */
class Pen {
  y: number;
  constructor(
    readonly page: PDFPage,
    readonly fonts: Fonts,
    top: number,
  ) {
    this.y = top;
  }
  at(text: string, x: number, size = 11, font = this.fonts.r) {
    this.page.drawText(text, {
      x,
      y: this.page.getHeight() - this.y,
      size,
      font,
    });
  }
  right(text: string, edge: number, size = 11, font = this.fonts.r) {
    this.at(text, edge - font.widthOfTextAtSize(text, size), size, font);
  }
  centre(text: string, middle: number, size = 11, font = this.fonts.r) {
    this.at(text, middle - font.widthOfTextAtSize(text, size) / 2, size, font);
  }
  /** A paragraph from `x` to `edge`; its first line starts at `first`. */
  prose(
    text: string,
    x: number,
    edge: number,
    o: {
      size?: number;
      pitch?: number;
      first?: number;
      justified?: boolean;
    } = {},
  ) {
    const { size = 11, pitch = 14, first = x, justified = false } = o;
    const f = this.fonts.r;
    const words = text.split(" ");
    const lines: { words: string[]; x: number }[] = [];
    let line = { words: [] as string[], x: first };
    for (const word of words) {
      const next = [...line.words, word].join(" ");
      if (
        line.words.length &&
        f.widthOfTextAtSize(next, size) > edge - line.x
      ) {
        lines.push(line);
        line = { words: [word], x };
      } else line.words.push(word);
    }
    lines.push(line);
    lines.forEach((l, i) => {
      if (justified && i < lines.length - 1 && l.words.length > 1) {
        const inked = l.words.reduce(
          (s, w) => s + f.widthOfTextAtSize(w, size),
          0,
        );
        const gap = (edge - l.x - inked) / (l.words.length - 1);
        let at = l.x;
        for (const w of l.words) {
          this.at(w, at, size);
          at += f.widthOfTextAtSize(w, size) + gap;
        }
      } else this.at(l.words.join(" "), l.x, size);
      this.y += pitch;
    });
  }
}

async function newDoc(face: "sans" | "serif") {
  const doc = await PDFDocument.create();
  const fonts: Fonts = {
    r: await embedDrawingFont(doc, ["A"], face),
    b: await embedDrawingFont(doc, ["A"], `${face}-bold`),
  };
  return { doc, fonts };
}

export const PROSE = [
  "Thank you for your order of 12 November and for the drawings that came with it. We have read them with care, and the work can be done in the time you ask for, provided the timber reaches us before the end of the month.",
  "The price in our first letter still holds. It covers the frames, the glass and two visits by our fitter, and it leaves out the painting, which your own decorator has agreed to do once the frames are dry.",
  "Please sign the enclosed copy and send it back to the address above. If anything in it is not as you remember our talk, call me before you sign, and we will put it right without delay.",
] as const;

/** A letter: the sender at the right, the date at the right edge, ragged text. */
export async function placedLetterPdf(): Promise<Uint8Array> {
  const { doc, fonts } = await newDoc("serif");
  const p = new Pen(doc.addPage([...A4]), fonts, 80);
  for (const line of ["Harbour Joinery", "12 Quay Street", "Port Ellen"]) {
    p.right(line, 523);
    p.y += 14;
  }
  p.y += 14;
  p.right("26 November 2026", 523);
  p.y += 28;
  p.at("Dear Ms Rahman,", 72);
  p.y += 24;
  for (const text of PROSE) {
    p.prose(text, 72, 523);
    p.y += 10;
  }
  p.y += 6;
  p.at("Yours sincerely,", 72);
  p.y += 48;
  p.at("Tomas Berg", 72);
  return doc.save();
}

/** An invoice: two halves of a header, a table of figures, totals, a footer. */
export async function placedInvoicePdf(): Promise<Uint8Array> {
  const { doc, fonts } = await newDoc("sans");
  const p = new Pen(doc.addPage([...LETTER_SIZE]), fonts, 66);
  p.at("Northwind Tools", 50, 16, fonts.b);
  p.right("INVOICE", 562, 16, fonts.b);
  p.y += 24;
  p.at("48 Mill Lane, Dhaka", 50, 10);
  p.right("Number: 2026-114", 562, 10);
  p.y += 40;
  p.at("Bill to: Karim Ahmed, 44 Lake Street, Chattogram", 50, 10);
  p.y += 34;
  const rows = [
    ["Description", "Qty", "Rate", "Amount"],
    ["Bench vice", "2", "600.00", "1,200.00"],
    ["Steel files, set", "3", "140.00", "420.00"],
    ["Delivery", "1", "243.00", "243.00"],
  ];
  rows.forEach((row, r) => {
    const f = r === 0 ? fonts.b : fonts.r;
    p.at(row[0]!, 55, 10, f);
    p.right(row[1]!, 350, 10, f);
    p.right(row[2]!, 440, 10, f);
    p.right(row[3]!, 557, 10, f);
    p.y += 18;
  });
  p.y += 22;
  p.right("Total due: 1,863.00", 557, 12, fonts.b);
  p.y += 40;
  p.at("Payment is due within thirty days of the date above.", 50, 10);
  p.y = 740;
  p.centre("Northwind Tools, registered in Dhaka", 306, 9);
  return doc.save();
}

/** A CV: a centred name, dates at the right edge, bullets set in. */
export async function placedCvPdf(): Promise<Uint8Array> {
  const { doc, fonts } = await newDoc("sans");
  const p = new Pen(doc.addPage([...LETTER_SIZE]), fonts, 70);
  p.centre("Amina Chowdhury", 306, 20, fonts.b);
  p.y += 20;
  p.centre("Dhaka  |  amina@example.com  |  +880 1700 000000", 306, 10);
  const heading = (text: string) => {
    p.y += 30;
    p.at(text, 60, 13, fonts.b);
    p.y += 18;
  };
  const role = (text: string, dates: string) => {
    p.at(text, 60, 11, fonts.b);
    p.right(dates, 552);
    p.y += 16;
  };
  const bullet = (text: string) => {
    p.at("\u2022", 78);
    p.prose(text, 90, 552);
    p.y += 2;
  };
  heading("Experience");
  role("Site engineer, Meghna Bridges", "2021 to 2026");
  bullet(
    "Led the survey of eleven river crossings and wrote the reports that the ministry used to choose which of them to repair first.",
  );
  bullet("Trained four junior engineers in load testing.");
  p.y += 10;
  role("Assistant engineer, Padma Roads", "2018 to 2021");
  bullet("Checked concrete deliveries and kept the test records.");
  bullet(
    "Drew the drainage plans for two villages, later built as drawn and still in use after three rainy seasons without a repair.",
  );
  heading("Education");
  role("BSc in civil engineering", "2014 to 2018");
  return doc.save();
}

/** A form: labels at the left, the answers under each other. */
export async function placedFormPdf(): Promise<Uint8Array> {
  const { doc, fonts } = await newDoc("sans");
  const p = new Pen(doc.addPage([...LETTER_SIZE]), fonts, 80);
  p.centre("Membership form", 306, 16, fonts.b);
  p.y += 40;
  for (const [label, answer] of [
    ["Full name:", "Salma Khatun"],
    ["Address:", "9 Garden Road, Sylhet"],
    ["Telephone:", "+880 1811 000000"],
    ["Member since:", "March, some years ago"],
  ] as const) {
    p.at(label, 72);
    p.at(answer, 220);
    p.y += 20;
  }
  p.y += 20;
  p.prose(
    "I agree to follow the rules of the club, to pay the yearly fee before the spring meeting, and to look after the tools that I borrow.",
    72,
    540,
  );
  p.y += 40;
  p.at("Signed at the office", 72);
  p.right("Date: 3 May 2026", 540);
  return doc.save();
}

/** Two pages of a report: headings, set-in first lines, bullets, page numbers. */
export async function placedReportPdf(): Promise<Uint8Array> {
  const { doc, fonts } = await newDoc("sans");
  for (const n of [1, 2]) {
    const p = new Pen(doc.addPage([...LETTER_SIZE]), fonts, 90);
    if (n === 1) {
      p.centre("Water use in the old town", 306, 18, fonts.b);
      p.y += 22;
      p.centre("A report to the council", 306, 12);
      p.y += 40;
    }
    p.at(
      `${n}. ${n === 1 ? "What we measured" : "What we found"}`,
      90,
      14,
      fonts.b,
    );
    p.y += 24;
    p.prose(PROSE[0], 90, 522, { first: 108 });
    p.prose(PROSE[1], 90, 522, { first: 108 });
    p.y += 12;
    for (const item of [
      "Pipes laid before the war lose a third of the water that enters them, most of it in the streets around the market.",
      "Meters read by hand are wrong one time in nine.",
      "Night use is falling.",
    ]) {
      p.at("\u2022", 108);
      p.prose(item, 122, 522);
      p.y += 4;
    }
    p.y += 12;
    p.prose(PROSE[2], 90, 522, { first: 108 });
    p.y = 748;
    p.centre(String(n), 306, 10);
  }
  return doc.save();
}

/** Three justified pages of a book, with mirrored margins, as printed books have. */
export async function placedBookPdf(): Promise<Uint8Array> {
  const { doc, fonts } = await newDoc("serif");
  for (const n of [0, 1, 2]) {
    const left = n % 2 === 0 ? 80 : 60;
    const right = left + 292;
    const p = new Pen(doc.addPage([432, 648]), fonts, 90);
    if (n === 0) {
      p.y = 130;
      p.centre("Chapter One", (left + right) / 2, 18);
      p.y += 44;
    }
    const body = { size: 11, pitch: 14, justified: true } as const;
    p.prose(PROSE[0], left, right, body);
    p.prose(PROSE[1], left, right, { ...body, first: left + 16 });
    p.prose(PROSE[2], left, right, { ...body, first: left + 16 });
    if (n === 1) {
      p.y += 10;
      p.prose(PROSE[1], left + 24, right - 24, body);
      p.y += 10;
      p.prose(PROSE[0], left, right, body);
    } else p.prose(PROSE[0], left, right, { ...body, first: left + 16 });
  }
  return doc.save();
}

/** A page stored on its side and shown upright (`/Rotate 90`). */
export async function placedTurnedPdf(): Promise<Uint8Array> {
  const { doc, fonts } = await newDoc("sans");
  const page = doc.addPage([792, 612]);
  page.setRotation(degrees(90));
  // Displayed (x, y from the top) of an upright 612 x 792 page.
  const at = (text: string, x: number, y: number, size = 11, f = fonts.r) =>
    page.drawText(text, { x: y, y: x, size, font: f, rotate: degrees(90) });
  const title = "Notice of meeting";
  at(title, 306 - fonts.b.widthOfTextAtSize(title, 16) / 2, 90, 16, fonts.b);
  const date = "7 June 2026";
  at(date, 540 - fonts.r.widthOfTextAtSize(date, 11), 130);
  let y = 170;
  for (const text of PROSE) {
    for (const line of wrap(text, fonts.r, 11, 468)) {
      at(line, 72, y);
      y += 14;
    }
    y += 12;
  }
  return doc.save();
}

const BENGALI = {
  title: "সভার বিজ্ঞপ্তি",
  date: "২৬ নভেম্বর ২০২৬",
  body: "আগামী সোমবার বিকেলে পাঠাগারের নিচতলায় সমিতির সভা হবে। সকল সদস্যকে সময়মতো আসতে অনুরোধ করা হচ্ছে। সভায় নতুন বছরের কাজ ও খরচ নিয়ে কথা হবে।",
  close: "ধন্যবাদ",
} as const;

/** A Bengali notice: a centred title, the date at the right edge. */
export async function placedBengaliPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const r = await embedDrawingFont(doc, Object.values(BENGALI));
  const p = new Pen(doc.addPage([...A4]), { r, b: r }, 90);
  p.centre(BENGALI.title, A4[0] / 2, 18);
  p.y += 36;
  p.right(BENGALI.date, 523, 12);
  p.y += 34;
  p.prose(BENGALI.body, 72, 523, { size: 12, pitch: 20 });
  p.y += 20;
  p.at(BENGALI.close, 72, 12);
  return doc.save();
}

export const PLACEMENT_FIXTURES: Readonly<
  Record<string, () => Promise<Uint8Array>>
> = {
  letter: placedLetterPdf,
  invoice: placedInvoicePdf,
  cv: placedCvPdf,
  form: placedFormPdf,
  report: placedReportPdf,
  book: placedBookPdf,
  turned: placedTurnedPdf,
  bengali: placedBengaliPdf,
};

/** `n` words of the prose, from its `from`th: no two paragraphs alike. */
const WORDS = [...PROSE, ...PROSE, ...PROSE, ...PROSE].join(" ").split(" ");
const words = (from: number, n: number) => {
  const at = (from * 7) % 100;
  return WORDS.slice(at, at + n).join(" ");
};

/** Paragraphs down to `foot`; the last one stops there. */
function fill(
  p: Pen,
  k: number,
  foot: number,
  x: number,
  edge: number,
  o: { size?: number; pitch?: number; justified?: boolean } = {},
) {
  for (let i = k; p.y + 4 * (o.pitch ?? 14) <= foot; i++) {
    p.prose(words(i, 38 + ((i * 13) % 17)), x, edge, o);
    p.y += 8;
  }
}

/** Two pages of prose, then four of a tall picture and its caption. */
export async function figurePagesPdf(): Promise<Uint8Array> {
  const { doc, fonts } = await newDoc("sans");
  for (let n = 0; n < 2; n++)
    fill(new Pen(doc.addPage([...A4]), fonts, 84), n, 765, 72, 523);
  const [w, h] = [40, 52];
  const rgb = Uint8Array.from({ length: w * h * 3 }, (_, i) => (i * 37) % 251);
  const picture = await embedRasterImage(
    doc,
    encodePngImage(w, h, "rgb8", rgb),
    "png",
  );
  for (let n = 0; n < 4; n++) {
    const p = new Pen(doc.addPage([...A4]), fonts, 712);
    await drawRasterImage(p.page, picture, {
      x: 80,
      y: 152,
      width: 435,
      height: 600,
    });
    p.at(`Figure ${n + 1}. The reading room, seen from the gallery.`, 72, 10);
  }
  return doc.save();
}

/** A book set well in, with a justified note in one page's margin. */
export async function marginNotePdf(): Promise<Uint8Array> {
  const { doc, fonts } = await newDoc("serif");
  for (let n = 0; n < 7; n++) {
    const page = doc.addPage([...A4]);
    fill(new Pen(page, fonts, 84), n, 765, 190, 525, { justified: true });
    if (n === 3)
      new Pen(page, fonts, 300).prose(words(3, 19), 60, 118, {
        size: 9,
        pitch: 11,
        justified: true,
      });
  }
  return doc.save();
}

/** A price list whose amounts end in the middle, before pages of prose. */
export async function priceListPdf(): Promise<Uint8Array> {
  const { doc, fonts } = await newDoc("sans");
  const p = new Pen(doc.addPage([...A4]), fonts, 110);
  for (let k = 0; k < 30; k++) {
    p.at(`${["Oak shelf", "Reading lamp", "Desk chair"][k % 3]!} ${k}`, 72);
    p.right(`${k * 7 + 12}.50`, 360);
    p.y += 20;
  }
  for (let n = 0; n < 2; n++)
    fill(new Pen(doc.addPage([...A4]), fonts, 84), n, 765, 72, 523);
  return doc.save();
}

/**
 * Ragged text to the foot of each page, with a header and a footer; the second page has
 * the longest line.
 */
export async function raggedReportPdf(): Promise<Uint8Array> {
  const { doc, fonts } = await newDoc("sans");
  for (let n = 0; n < 3; n++) {
    const p = new Pen(doc.addPage([...A4]), fonts, 40);
    p.at("Quarterly report of the reading society", 57, 9);
    p.y = 70;
    fill(p, n, 790, 57, [529, 541, 533][n]!, { size: 10, pitch: 12 });
    p.y = 818;
    p.at(`Page ${n + 1} of 3`, 57, 9);
  }
  return doc.save();
}

/** A page of a preprint: ragged prose, and a stamp up the left margin. */
export async function stampedPdf(): Promise<Uint8Array> {
  const { doc, fonts } = await newDoc("serif");
  const page = doc.addPage([...A4]);
  page.drawText("arXiv:2101.00001v1 [cs.CL] 5 Jan 2021", {
    x: 32,
    y: 280,
    size: 18,
    font: fonts.r,
    rotate: degrees(90),
  });
  fill(new Pen(page, fonts, 110), 1, 765, 108, 500);
  return doc.save();
}

/** Ragged prose, and on the second page a table that stands out further. */
export async function outstandingTablePdf(): Promise<Uint8Array> {
  const { doc, fonts } = await newDoc("sans");
  for (let n = 0; n < 2; n++) {
    const p = new Pen(doc.addPage([...A4]), fonts, 84);
    if (n === 1) {
      for (let k = 0; k < 25; k++) {
        p.at(["Oak shelf", "Reading lamp", "Desk chair"][k % 3]!, 72);
        p.at(`${k * 40 + 75}.00`, 300);
        p.right(`${k * 7 + 12}.50`, 560);
        p.y += 18;
      }
      p.y += 14;
    }
    fill(p, n, 765, 72, 523);
  }
  return doc.save();
}

/**
 * Pages whose first drafts came out badly in Word (review of 2026-12-26):
 * blank pages, text one letter wide, twice the pages. Each has its own test.
 */
export const PLACEMENT_TRAPS: Readonly<
  Record<string, () => Promise<Uint8Array>>
> = {
  figurePages: figurePagesPdf,
  marginNote: marginNotePdf,
  priceList: priceListPdf,
  raggedReport: raggedReportPdf,
  stamped: stampedPdf,
  outstandingTable: outstandingTablePdf,
};
