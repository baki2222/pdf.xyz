/**
 * Does THIS worker image read a page in the order its writer meant (wave 10,
 * 2026-12-26, heartbeat key `docxReadingOrder`)? Four generated pages for the
 * start-up proof (`provesDocxReadingOrder`): an address over running text, two
 * columns between a title and a caption that both cross them, a contract,
 * its clauses' numbers out at the left under a short title, and an essay in
 * double spacing. Every line of the four stands further from the next than
 * poppler joins (1.5 times its letters' size), so an image that does not put
 * such lines together answers no on all of them. An image before
 * this key writes the address on one line, the columns in slices, and "1.1",
 * "1.2" and "1.3" before the contract's title.
 */
import { PDFDocument } from "pdf-lib";
import { embedDrawingFont } from "@/lib/pdf/unicode-font";
import {
  asXmlCarries,
  docxPageTexts,
  readDocxStructure,
} from "./docx-structure";

const LEFT = [
  "The ferry leaves the harbour every morning at seven",
  "and comes back at noon, when the tide is at its lowest",
  "and the boats can be washed on the stones of the pier.",
] as const;
const RIGHT = [
  "Nobody on the island owns a car, and the narrow road",
  "from the pier to the village is walked by all who live",
  "there, with a cart for whatever is too heavy to carry.",
] as const;
const LEFT_BELOW = [
  "When the wind is from the north the boats are kept in,",
  "and the men who mend the nets sit in the hall with the",
  "door shut and tell old stories to the children there.",
] as const;
const RIGHT_BELOW = [
  "The paper is printed on the mainland and gets here one",
  "day late, which is no trouble to those who read it, as",
  "hardly anything in it is about them or cannot wait.",
] as const;
/** An essay's first page: who wrote it, a title, paragraphs with an indent. */
const ESSAY = {
  head: ["Mina Berg", "Professor Dahl", "History 101", "12 March 2026"],
  title: "The Harbour",
  paragraphs: [
    [LEFT[0], LEFT[1], "and the boats can be washed."],
    [RIGHT[0], RIGHT[1], "there, with a cart."],
  ],
} as const;
const ACROSS = LEFT.map((l, i) => `${l} ${RIGHT[i]!.toLowerCase()}`);

export const DOCX_READING_ORDER_PROBE = {
  address: ["Harbour Office", "12 Pier Road", "Port Ellen"],
  across: ACROSS,
  contract: "Agreement",
  clauses: [
    ["1.1", LEFT],
    ["1.2", RIGHT],
    ["1.3", LEFT],
  ],
  title: "The ferry and the road, and what the island makes of them both",
  /**
   * Left and right, one under the other: the white between falls level. Four
   * texts: with two, slices and columns would read the same.
   */
  columns: [
    [LEFT, RIGHT],
    [LEFT_BELOW, RIGHT_BELOW],
  ],
  caption: "The pier in winter, seen from the market, with the ferry beside it",
  essay: ESSAY,
} as const;

const PITCH = 14;
/** Double spacing for letters of 11 points. */
const DOUBLE = 26;

export async function docxReadingOrderProbePdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const p = DOCX_READING_ORDER_PROBE;
  const font = await embedDrawingFont(
    doc,
    [
      ...p.address,
      ...p.across,
      ...LEFT,
      ...RIGHT,
      ...LEFT_BELOW,
      ...RIGHT_BELOW,
      ...p.clauses.map(([n]) => n),
      p.contract,
      p.title,
      p.caption,
      ...p.essay.head,
      p.essay.title,
      ...p.essay.paragraphs.flat(),
    ],
    "sans",
  );
  const sheet = () => {
    const page = doc.addPage([612, 792]);
    return (lines: readonly string[], x: number, y: number, size = 9) =>
      lines.forEach((text, i) =>
        page.drawText(text, { x, y: 792 - y - i * PITCH, size, font }),
      );
  };
  const first = sheet();
  first(p.address, 54, 80);
  first(p.across, 54, 150);
  const second = sheet();
  second([p.title], 100, 80, 12);
  p.columns.forEach(([left, right], i) => {
    second(left, 54, 120 + i * 70);
    second(right, 318, 120 + i * 70);
  });
  second([p.caption], 100, 280);
  const third = sheet();
  third([p.contract], 270, 60, 16);
  p.clauses.forEach(([label, text], i) => {
    third([label], 54, 100 + i * 52);
    third(text, 90, 100 + i * 52);
  });
  const fourth = sheet();
  p.essay.head.forEach((line, i) => fourth([line], 54, 60 + i * DOUBLE, 11));
  fourth([p.essay.title], 270, 60 + 4 * DOUBLE, 11);
  p.essay.paragraphs.flat().forEach((line, i) => {
    const indent = i % p.essay.paragraphs[0].length === 0 ? 36 : 0;
    fourth([line], 54 + indent, 60 + (5 + i) * DOUBLE, 11);
  });
  return doc.save();
}

/** What the four pages read as, a paragraph a line. */
export function docxReadingOrderProbeText(): string[][] {
  const p = DOCX_READING_ORDER_PROBE;
  const one = (lines: readonly string[]) => lines.join(" ");
  return [
    [...p.address, one(p.across)],
    [
      p.title,
      ...[0, 1].flatMap((side) => p.columns.map((row) => one(row[side]!))),
      p.caption,
    ],
    [p.contract, ...p.clauses.map(([label, text]) => `${label} ${one(text)}`)],
    [...p.essay.head, p.essay.title, ...p.essay.paragraphs.map(one)],
  ];
}

/** The first line of the .docx that is not the probe's, or null. */
export async function docxReadingOrderProblem(
  docx: Uint8Array,
): Promise<string | null> {
  const got = docxPageTexts(await readDocxStructure(docx)).map((page) =>
    page.split("\n").map((l) => l.replace(/\s+/g, " ").trim()),
  );
  const want = docxReadingOrderProbeText().map((page) =>
    page.map(asXmlCarries),
  );
  if (got.length !== want.length) return `${got.length} pages`;
  for (const [k, page] of want.entries())
    for (let i = 0; i < Math.max(page.length, got[k]!.length); i++)
      if (page[i] !== got[k]![i])
        return `page ${k + 1}: "${got[k]![i] ?? ""}" where "${page[i] ?? ""}" stands`;
  return null;
}
