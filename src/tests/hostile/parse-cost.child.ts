// Parse-cost child: counts the steps each of the worker's readers takes on hostile
// text at two sizes, four times apart. In a process of its own because the counters
// are V8's, for the whole process, and because the built-in searches are wrapped
// while a reader runs (../step-meter). The parent is ./parse-cost.test.ts.
//
// Reports { tooMuch: { <reader>: string[] }, readings, ran, controls }.
import JSZip from "jszip";
import { boundToolNotes } from "../../lib/jobs/tool-notes";
import { normalizeExtractedText } from "../../lib/pdf/text";
import { anchorTargets } from "../../lib/workers/epub/anchors";
import { openEpub, type EpubBook } from "../../lib/workers/epub/package";
import {
  findAll,
  findOutermost,
  parseXml,
  textOf,
  textsIn,
} from "../../lib/workers/epub/xml";
import { CdpConnection } from "../../lib/workers/html-render/cdp";
import { htmlDocumentContentType } from "../../lib/workers/html-render/charset";
import { xhtmlEmptyElementsForHtml } from "../../lib/workers/html-render/native";
import { packPrintedPdf } from "../../lib/workers/html-render/pack";
import { cssHasPrintRules } from "../../lib/workers/html-render/print-css";
import { sanitizeNativeDiagnostics } from "../../lib/workers/native-diagnostics";
import { skippedSidecarPages } from "../../lib/workers/ocr-sidecar";
import { DEFAULT_CSV_IMPORT } from "../../lib/workers/office-conversion/csv-import";
import {
  detectCsvCharset,
  resolveCsvImport,
} from "../../lib/workers/office-conversion/csv-filter";
import { isEncryptedDoc } from "../../lib/workers/office-conversion/doc-lock";
import {
  isEncryptedOdf,
  isEncryptedOoxml,
} from "../../lib/workers/office-conversion/errors";
import { rewriteWorksheetXml } from "../../lib/workers/office-conversion/xlsx-page-setup";
import { mayHavePictures } from "../../lib/workers/page-pictures/before-ghostscript";
import { runPdfToPdfA } from "../../lib/workers/pdf-archive/engine";
import { flowText } from "../../lib/workers/pdf-text/flow";
import {
  parseBboxFlow,
  parseBboxLayout,
  parseLayoutText,
} from "../../lib/workers/pdf-text/parse";
import {
  hasOutlinedLetters,
  LetterPaints,
  LetterScales,
} from "../../lib/workers/pdf-to-svg/letter-outlines";
import { scanPdfPages } from "../../lib/workers/pdf-office-export/page-scan";
import { joinPage } from "../../lib/workers/pdf-text/whole-words";
import { joinLayoutPage } from "../../lib/workers/pdf-text/whole-words-layout";
import {
  type DrawnGlyph,
  stretchSteps,
} from "../../lib/workers/pdf-text/drawn-stretches";
import { atOnce } from "../../lib/workers/breathe";
import { decodeDrawing } from "../../lib/workers/svg-to-pdf/decode";
import { cleanPageSvg } from "../../lib/workers/pdf-to-svg/page-svg";
import {
  outlinesLetters,
  paintsWithInks,
} from "../../lib/workers/pdf-to-svg/print-colours";

import { PIECES } from "../hostile-pieces";
import { pageOf, says } from "../named-letters-page";
import { openStepMeter } from "../step-meter";
import { reportResult } from "./report";

const SMALL = 1_000;
const TIMES = 4;
/** Between four (in proportion) and sixteen (each part reads all the others). */
const MOST = 6;

const bytes = (text: string) => Buffer.from(text, "latin1");
const SETUP = { orientation: "landscape", fitColumnsToWidth: true } as const;

async function epub(opf: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("mimetype", "application/epub+zip");
  zip.file(
    "META-INF/container.xml",
    '<container><rootfile full-path="o.opf"/></container>',
  );
  zip.file("o.opf", opf);
  zip.file("c.xhtml", "<html/>");
  return zip.generateAsync({ type: "uint8array" });
}
const opf = (metadata: string, spine = "") =>
  `<package><metadata>${metadata}</metadata><manifest><item id="c" href="c.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="c"/>${spine}</spine></package>`;

interface Entry {
  /** What a visitor's text is put into, before the work that is counted. */
  prepare(text: string): Promise<() => unknown> | (() => unknown);
  /** Pieces only this reader knows, beside {@link PIECES}. */
  words?: readonly string[];
}
const reads = (read: (text: string) => unknown, words?: readonly string[]) => ({
  prepare: (text: string) => () => read(text),
  words,
});

const ENTRIES: Readonly<Record<string, Entry>> = {
  "a worksheet's text": reads(
    (t) => rewriteWorksheetXml(t, SETUP),
    ["<worksheet ", "<worksheet>"],
  ),
  "a worksheet's elements": reads(
    (t) => rewriteWorksheetXml(`<worksheet>${t}</worksheet>`, SETUP),
    [
      "<sheetPr>",
      "<sheetPr ",
      "<pageSetup/>",
      "<pageSetup ",
      "<extLst>",
      "<c/>",
    ],
  ),
  "a worksheet's sheetPr": reads(
    (t) =>
      rewriteWorksheetXml(
        `<worksheet><sheetPr>${t}</sheetPr></worksheet>`,
        SETUP,
      ),
    ["<pageSetUpPr ", "<pageSetUpPr/>"],
  ),
  "a worksheet's pageSetup": reads(
    (t) =>
      rewriteWorksheetXml(`<worksheet><pageSetup ${t}/></worksheet>`, SETUP),
    [" orientation", "fitToWidth='", ' orientation = "'],
  ),
  "a book's XML": reads(
    (t) => {
      const root = parseXml(t);
      return [
        textOf(root),
        findAll(root, "a"),
        findOutermost(root, "a"),
        textsIn(root, "a", 100),
      ];
    },
    ["<a>", "</a>", "</b>", "<a/>", "<a x='1'>"],
  ),
  "a book's package": {
    prepare: async (t) => {
      const book = await epub(opf(t));
      return () => openEpub(book);
    },
    words: [
      "<creator id='a'>x</creator>",
      "<meta refines='#b' property='role'>x</meta>",
      "<title>",
      "<description>",
      // Never closed: each is inside all the ones before it.
      "<creator>x",
      "<subject>x",
      "<identifier>x",
      "<meta refines='#a' property='role'>x",
    ],
  },
  "a book's description": {
    prepare: async (t) => {
      const book = await epub(
        opf(`<description><![CDATA[${t}]]></description>`),
      );
      return () => openEpub(book);
    },
  },
  "a book's spine": {
    prepare: async (t) => {
      const book = await epub(opf("", t));
      return () => openEpub(book);
    },
    words: ["<itemref idref='c' linear='no'/>"],
  },
  "a chapter's links": reads(
    (t) =>
      anchorTargets({
        chapters: [{ path: "a.xhtml" }, { path: "b.xhtml" }],
        toc: [],
        serve: () => ({ body: bytes(t), contentType: "" }),
      } as unknown as EpubBook),
    ["href", "href=", 'href="b.xhtml#a"', "href='"],
  ),
  "a chapter's empty elements": reads(
    (t) => xhtmlEmptyElementsForHtml(bytes(t)),
    ["<a x", "<a x=y ", "<a x='", "<a/>"],
  ),
  "a page's charset": reads(
    (t) => htmlDocumentContentType(bytes(t)),
    ["<meta ", " a=//", "<meta charset=x>"],
  ),
  "a page's style rules": reads(cssHasPrintRules, [
    "/*",
    "*/",
    "@import ",
    "@media ",
    "@media print{",
    "@media print{}",
    "{",
    "}",
    ";",
  ]),
  "a PDF the browser printed": reads(
    (t) => {
      const body = `%PDF-1.4\n%x\n1 0 obj\n[${t}]\nendobj\n`;
      return packPrintedPdf(
        bytes(
          `${body}xref\n0 2\n0000000000 65535 f \n0000000012 00000 n \ntrailer\n<</Size 2\n/Root 1 0 R>>\nstartxref\n${body.length}\n%%EOF\n`,
        ),
      );
    },
    ["<<", ">>", "[", "[]", "<a>", "(", "(\\(", "/A 1 0 R ", "/Length 1\n"],
  ),
  "the browser's messages": {
    // One message that comes in many pieces: a piece per character.
    prepare: (t) => () => {
      let arrived: (chunk: Buffer) => void = () => {};
      new CdpConnection({
        write: () => {},
        onData: (listener: (chunk: Buffer) => void) => (arrived = listener),
        onClose: () => {},
      } as unknown as ConstructorParameters<typeof CdpConnection>[0]);
      for (const c of t) arrived(bytes(c));
      arrived(Buffer.from([0]));
    },
  },
  "a drawing's letters": reads(
    (t) => [
      decodeDrawing(bytes(t)),
      decodeDrawing(bytes(`<?xml ${t}?><svg/>`)),
    ],
    ["encoding", "encoding=", "encoding = '", "?>", " \n"],
  ),
  "a CSV file": reads((t) => {
    const file = bytes(t);
    return [detectCsvCharset(file), resolveCsvImport(file, DEFAULT_CSV_IMPORT)];
  }),
  "a PDF's end": reads(
    (t) =>
      runPdfToPdfA(bytes(`%PDF-1.4\n%%EOF${t}`), {
        ghostscript: {
          convertToPdfA: () => Promise.reject(new Error("not run")),
        },
      } as unknown as Parameters<typeof runPdfToPdfA>[1]),
    [" obj", "0 obj", " 0 obj"],
  ),
  "a PDF's pictures": reads(
    (t) => mayHavePictures(bytes(t)),
    ["/Image", "/ImageB", "/ImageB /ImageC "],
  ),
  "a PDF's text": reads(parseLayoutText, ["\f", "a\f", "\r\n", "a  "]),
  "a PDF's words": reads(
    (t) => {
      const page = `<page width="600" height="800"><flow><block>${t}`;
      return [parseBboxLayout(page), flowText(parseBboxFlow(page))];
    },
    [
      '<word xMin="1" yMin="2" xMax="3" yMax="4">a</word>',
      '<line><word xMin="1" yMin="2" xMax="3" yMax="4">a</word></line>',
      "<block>",
      "<page>",
    ],
  ),
  "a page mutool drew": reads(
    (t) => {
      try {
        return cleanPageSvg(
          `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="9pt" height="9pt" viewBox="0 0 9 9">\n${t}\n</svg>\n`,
          1 << 20,
        );
      } catch {
        // A page that is no SVG is refused where it stops being one.
        return null;
      }
    },
    [
      "<g>",
      "</g>",
      '<path d="M0 0H1" fill="#000000"/>\n',
      '<text font-family="',
      '<g inkscape:label="',
      '">\n',
      "&#x0001;",
      "M0 0",
    ],
  ),
  "a page's letters as shapes": reads(
    (t) => {
      try {
        return new LetterPaints(
          `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="9pt" height="9pt" viewBox="0 0 9 9">\n${t}\n</svg>\n`,
        );
      } catch {
        // As a page that is no SVG, above.
        return null;
      }
    },
    [
      "<use ",
      '<use stroke="#',
      '<use stroke="#000000"/>\n',
      '<use transform="matrix(1,0,0,1,1,1)" stroke="#000000"/>\n',
      ">",
    ],
  ),
  "letters in one place": {
    // One for each character: asked for one after the other.
    prepare: (t) => {
      const paints = new LetterPaints(
        `<svg>${'<use stroke="#000000"/>'.repeat(t.length)}</svg>`,
      );
      return () => {
        while (paints.next(0, 0));
      };
    },
  },
  "a page's letters as text": reads(
    (t) => {
      try {
        return new LetterScales(
          `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" width="9pt" height="9pt" viewBox="0 0 9 9">\n${t}\n</svg>\n`,
        );
      } catch {
        // As a page that is no SVG, above.
        return null;
      }
    },
    [
      "<text ",
      '<text fill="#000000"><tspan x="1" y="1">a</tspan></text>\n',
      '<text transform="matrix(1 0 0 1 1 1)">',
      '<text><tspan y="1" x="',
      "1 ",
      ">",
    ],
  ),
  "a page's outlined letters": reads(hasOutlinedLetters, [
    "<use ",
    "<use a",
    ' stroke="',
    ' stroke="# ',
    "<",
    " ",
  ]),
  "a page's letters as lines": reads(
    (t) => outlinesLetters(bytes(t)),
    ["Tr", "0 Tr ", "7", "7 ", "\0 Tr", "/Tr "],
  ),
  "a page's paint": reads(
    (t) => paintsWithInks(bytes(t)),
    [
      "k ",
      "%k ",
      "EI k ",
      "1 0 0 0 k ",
      "(1 0 0 0 k ) Tj ",
      "BI ",
      "ID ",
      "/CMYK gs ",
      "[ ",
    ],
  ),
  "an engine's report": reads((t) =>
    sanitizeNativeDiagnostics(t, ["/tmp/pdfxyz-a/in.pdf"]),
  ),
  // Lines that all differ: nothing is dropped as a repeat.
  "an engine's report, no line twice": reads((t) =>
    sanitizeNativeDiagnostics(
      Array.from({ length: t.length / 8 }, (_, i) => `line ${i}`).join("\n"),
      [],
    ),
  ),
  "a tool's notes": reads((t) => boundToolNotes([t, ...t.split("a")])),
  "extracted text": reads(normalizeExtractedText, ["a  ", "\r\n"]),
  "OCR's text file": reads(skippedSidecarPages, [
    "[OCR skipped on page 1",
    "\f",
  ]),
  "an Office file's envelope": reads(
    (t) => {
      const ole = bytes(
        `${"\u00d0\u00cf\u0011\u00e0\u00a1\u00b1\u001a\u00e1"}${t}`,
      );
      const zip = bytes(`PK\u0003\u0004${t}`);
      return [isEncryptedOoxml(ole), isEncryptedOdf(zip), isEncryptedDoc(ole)];
    },
    ["PK\u0001\u0002", "PK\u0005\u0006", "E\0n\0c\0"],
  ),
};

/** An old .doc of `size` bytes whose sector chains lead back into themselves. */
function loopingDoc(size: number): Uint8Array {
  const file = new Uint8Array(size);
  const view = new DataView(file.buffer);
  const set = (at: number, value: number) => view.setUint32(at, value, true);
  file.set([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  view.setUint16(30, 9, true);
  const sectors = size / 512 - 1;
  // One sector answers for every sector number, the list of them included.
  for (let i = 0; i < 109; i++) set(76 + i * 4, 0);
  set(68, 1);
  for (let i = 0; i < 127; i++) set(1024 + i * 4, 0);
  set(1024 + 508, 1);
  set(48, sectors - 1);
  for (let i = 0; i < 128; i++) set(512 + i * 4, sectors - 1 - ((i * 7) % 100));
  return file;
}

const meter = openStepMeter();
const ran = new Set<string>();

async function stepsOf(work: () => unknown): Promise<number> {
  const { steps, files } = await meter.measure(work);
  for (const file of files) ran.add(file);
  return steps;
}

/** The texts one entry point is given: each piece over and over, then pairs of its own. */
function shapes(words: readonly string[] = []) {
  const run = (piece: string, size: number, more: number) =>
    piece.repeat(Math.ceil(size / piece.length) + more);
  return [
    ...[...PIECES, ...words].map((piece) => ({
      name: `${JSON.stringify(piece)} over and over`,
      text: (size: number, more: number) => run(piece, size, more),
    })),
    ...words.flatMap((a) =>
      words
        .filter((b) => b !== a)
        .map((b) => ({
          name: `${JSON.stringify(a)}, then ${JSON.stringify(b)}`,
          text: (size: number, more: number) =>
            run(a, size / 2, more) + run(b, size / 2, more),
        })),
    ),
  ];
}

const tooMuch: Record<string, string[]> = {};
let readings = 0;

async function compare(
  reader: string,
  shape: string,
  prepare: (
    size: number,
    more: number,
  ) => Promise<() => unknown> | (() => unknown),
): Promise<void> {
  // With one piece more as well: an odd number of quotes can end a reader at
  // once where an even number is read to the end.
  const works = [
    await prepare(SMALL, 0),
    await prepare(SMALL, 1),
    await prepare(SMALL * TIMES, 0),
    await prepare(SMALL * TIMES, 1),
  ];
  meter.reset();
  const steps: number[] = [];
  for (const work of works) steps.push(await stepsOf(work));
  const small = Math.max(steps[0]!, steps[1]!);
  const large = Math.max(steps[2]!, steps[3]!);
  readings += 1;
  if (large > small * MOST)
    tooMuch[reader]!.push(
      `${shape}: ${small} steps, then ${large} for ${TIMES} times the text`,
    );
}

/** Faults of the kinds that were here, so that a blind count cannot pass. */
const text = (size: number) => "a<".repeat(size / 2);
const growth = async (work: (t: string) => unknown) =>
  (meter.reset(), await stepsOf(() => work(text(SMALL * TIMES)))) /
  (await stepsOf(() => work(text(SMALL))));
async function main(): Promise<void> {
  for (const [reader, entry] of Object.entries(ENTRIES)) {
    tooMuch[reader] = [];
    for (const shape of shapes(entry.words))
      await compare(reader, shape.name, (size, more) =>
        entry.prepare(shape.text(size, more)),
      );
  }
  const DOC = "an old .doc whose chains lead back into themselves";
  tooMuch[DOC] = [];
  await compare(DOC, "a loop", (size) => {
    const file = loopingDoc(512 * (size / 5));
    return () => isEncryptedDoc(file);
  });

  // Drawn over and over at one place: letters, spaces, names, many shapes that
  // one name stands for, and shapes that go for the letter before them.
  const SLIDE = "a slide in an Indian script";
  tooMuch[SLIDE] = [];
  const SAME = "1 0 0 1 20 50 Tm";
  for (const [shape, piece] of Object.entries({
    letters: `(mul) Tj ${SAME} `,
    spaces: `( ) Tj ${SAME} `,
    "letters and spaces": `(m ) Tj ${SAME} `,
    names: `${says("ল্য")} (x) Tj EMC ${SAME} `,
    "shapes without a letter, side by side": "(x) Tj ",
    "one name for many": "x",
  }))
    await compare(SLIDE, shape, async (size, more) => {
      const all = piece.repeat((piece === "x" ? size : size / 5) + more);
      // "x" is 10 wide at this size: drawn back over itself, it stays on the page.
      const drawn =
        piece === "x" ? `${says("ল্য")} -10 Tc (${all}) Tj 0 Tc EMC` : all;
      const page = await pageOf(
        `BT /F 20 Tf 20 50 Td (m) Tj ${drawn} (m) Tj ET`,
      );
      return () => scanPdfPages(page);
    });

  // Poppler's answer for such a page: one word in very many pieces, alone and
  // beside others; boxes as high as the page; words over one another.
  const WORDS = "the words of a page in an Indian script";
  tooMuch[WORDS] = [];
  interface Piece {
    x: number;
    y?: number;
    object?: number;
    high?: number;
  }
  for (const [shape, piece] of Object.entries({
    "one word in many pieces": (i) => ({ x: i / 100 }),
    "that word beside many others": (i, n) =>
      i < n / 2 ? { x: i / 100 } : { x: 20 * i, object: i },
    "boxes as high as the page": (i, n) => ({
      x: 20 * i,
      object: i,
      high: 500 * n,
    }),
    "a page of short lines": (i) => ({
      x: 5 * (i % 2),
      y: 12 * (i >> 1),
      object: i >> 1,
    }),
  } satisfies Record<string, (i: number, n: number) => Piece>) as [
    string,
    (i: number, n: number) => Piece,
  ][])
    await compare(WORDS, shape, (size, more) => {
      const count = size / 5 + more;
      const words = Array.from({ length: count }, (_, i) => piece(i, count));
      const glyphs = words.map(({ x, y = 0, object = 1 }): DrawnGlyph => ({
        object,
        x,
        end: x + 5,
        y: 100 + y,
        size: 10,
        text: "ক",
        shape: "f ক",
        font: "f",
      }));
      const boxes = words
        .map(
          ({ x, y = 0, high = 10 }) =>
            `<word xMin="${x}" yMin="${92 + y - high}" xMax="${x + 5}" yMax="${102 + y + high}">ক</word>`,
        )
        .join("");
      const page = `<page><line>${boxes}</line></page>`;
      const row = "ক ".repeat(count);
      return () => {
        const { joins } = joinPage(page, atOnce(stretchSteps(glyphs)));
        return joinLayoutPage(row, joins);
      };
    });

  const controls = {
    "a search again from every opening": await growth((t) => {
      for (let at = t.indexOf("<"); at >= 0; at = t.indexOf("<", at + 1))
        t.indexOf(">", at);
    }),
    "a list searched once per item": await growth((t) => {
      const seen: number[] = [];
      for (let i = 0; i < t.length; i++) if (!seen.includes(i)) seen.push(i);
    }),
    "all joined again for each piece": await growth((t) => {
      let whole = Buffer.alloc(0);
      for (const c of t) whole = Buffer.concat([whole, Buffer.from(c)]);
    }),
    "our own loop inside another": await growth((t) => {
      const root = parseXml("<a>".repeat(t.length / 20));
      for (let i = 0; i < t.length / 20; i++) textOf(root);
    }),
  };
  const once = await growth((t) => {
    for (let at = t.indexOf("<"); at >= 0; at = t.indexOf("<", at + 1));
  });
  meter.close();
  reportResult({
    tooMuch,
    readings,
    ran: [...ran],
    controls,
    once,
    most: MOST,
  });
}

void main();
