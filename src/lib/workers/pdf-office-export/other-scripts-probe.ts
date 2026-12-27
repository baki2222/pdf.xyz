/**
 * The second page of the typefaces probe (`docxTypefacesProbePdf`, since
 * 2026-12-27): a Russian, a Hebrew and a Bengali line, for the two halves of
 * the rule in `./typeface-letters`. A word names the typeface the PDF has when
 * that typeface has its letters, and no typeface when it has not.
 *
 * The page only NAMES its fonts, as a PDF without embedded fonts does, and says
 * what letter each code is. So it needs no font of the image. The Hebrew line
 * stands as a browser draws it, its first word at the right; that it is read in
 * order is another proof's (`./right-to-left-probe`), and is not asked here.
 */
import { type PDFDocument, PDFName } from "pdf-lib";
import type { DocxReadRun } from "./docx-structure";

export const OTHER_SCRIPTS_PROBE = {
  russian: "Договор подписан сегодня",
  hebrew: "ההסכם נחתם היום",
  /** The control: Arial has no Bengali. */
  bengali: "আজ কাজ শেষ",
} as const;
type Line = keyof typeof OTHER_SCRIPTS_PROBE;

const LINES: Readonly<
  Record<Line, { font: string; y: number; named?: string; letter: RegExp }>
> = {
  russian: {
    font: "ArialMT",
    y: 720,
    named: "Arial",
    letter: /\p{Script=Cyrillic}/gu,
  },
  hebrew: {
    font: "TimesNewRomanPSMT",
    y: 660,
    named: "Times New Roman",
    letter: /\p{Script=Hebrew}/gu,
  },
  bengali: { font: "ArialMT", y: 600, letter: /\p{Script=Bengali}/gu },
};
const SIZE = 12;
const LEFT = 72;
const RIGHT = 540;
/** Every sign is half as wide as it is high. */
const WIDE = 500;

export function addOtherScriptsPage(doc: PDFDocument): void {
  const page = doc.addPage([612, 792]);
  const { context } = doc;
  const signs = [
    ...new Set(Object.values(OTHER_SCRIPTS_PROBE).join(" ")),
  ].sort();
  const hex = (n: number, digits: number) =>
    n.toString(16).toUpperCase().padStart(digits, "0");
  const code = (sign: string) => hex(33 + signs.indexOf(sign), 2);
  const unicode = (sign: string) => hex(sign.codePointAt(0)!, 4);
  const letters = context.register(
    context.stream(
      [
        "/CIDInit /ProcSet findresource begin 12 dict begin begincmap",
        "/CMapName /Probe def /CMapType 2 def",
        "1 begincodespacerange <00> <FF> endcodespacerange",
        `${signs.length} beginbfchar`,
        ...signs.map((s) => `<${code(s)}> <${unicode(s)}>`),
        "endbfchar endcmap end end",
      ].join("\n"),
    ),
  );
  const drawing = (Object.keys(LINES) as Line[]).map((line) => {
    const { font, y } = LINES[line];
    page.node.setFontDictionary(
      PDFName.of(font),
      context.register(
        context.obj({
          Type: "Font",
          Subtype: "TrueType",
          BaseFont: font,
          FirstChar: 33,
          LastChar: 32 + signs.length,
          Widths: signs.map(() => WIDE),
          FontDescriptor: {
            Type: "FontDescriptor",
            FontName: font,
            Flags: 4,
            FontBBox: [0, -200, 1000, 900],
            ItalicAngle: 0,
            Ascent: 900,
            Descent: -200,
            CapHeight: 700,
            StemV: 80,
          },
          Encoding: {
            Type: "Encoding",
            Differences: [33, ...signs.map((s) => `uni${unicode(s)}`)],
          },
          ToUnicode: letters,
        }),
      ),
    );
    const typed = OTHER_SCRIPTS_PROBE[line];
    const text = line === "hebrew" ? [...typed].reverse().join("") : typed;
    const width = ([...text].length * WIDE * SIZE) / 1000;
    const x = line === "hebrew" ? RIGHT - width : LEFT;
    const codes = [...text].map(code).join("");
    return `BT /${font} ${SIZE} Tf 1 0 0 1 ${x} ${y} Tm <${codes}> Tj ET`;
  });
  page.node.addContentStream(
    context.register(context.stream(drawing.join("\n"))),
  );
}

/**
 * The first of the three lines whose words are not as they must be, or null:
 * a letter of it is missing, or a run holding one names another typeface than
 * the line's (in `w:ascii`, `w:hAnsi` and `w:cs`; for Bengali, any at all).
 */
export function otherScriptsProblem(runs: readonly DocxReadRun[]): Line | null {
  for (const line of Object.keys(LINES) as Line[]) {
    const { letter, named } = LINES[line];
    const all = (text: string) => (text.match(letter) ?? []).sort().join("");
    const own = runs.filter((r) => all(r.text) !== "");
    if (
      all(own.map((r) => r.text).join("")) !== all(OTHER_SCRIPTS_PROBE[line]) ||
      own.some(
        (r) =>
          r.fonts !== named || r.fontsHAnsi !== named || r.fontsCs !== named,
      )
    )
      return line;
  }
  return null;
}
