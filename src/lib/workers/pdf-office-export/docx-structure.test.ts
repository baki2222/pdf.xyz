// @vitest-environment node
// @native-canvas
/**
 * `./docx-structure`: the structural reader the engine's check before
 * delivery stands on. Every check has a negative control here, and the
 * reader is held to the whole corpus the engine writes (which must be clean)
 * and to jsdom's XML parser (which must agree on every part).
 */
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { wordCorpus, wordCorpusGenerators } from "@/tests/docx-word-corpus";
import { SURROUNDED_INVOICE_BBOX } from "@/tests/poppler-samples";
import { flowText } from "../pdf-text/flow";
import { parseBboxFlow } from "../pdf-text/parse";
import { docxDocumentOf } from "./docx-layout";
import { docxPackage, TABLE_END, WORD_PAGE_BREAK } from "./docx-package";
import {
  docxPageTexts,
  docxLayoutProblems,
  docxStructureProblems,
  parseXml,
  readDocxStructure,
  type DocxBodyBlock,
} from "./docx-structure";
import { xmlProblems } from "./validate-ooxml";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/** A minimal package around `body`, with optional extra relationships. */
async function docx(
  body: string,
  opts: { rels?: string; parts?: Record<string, string> } = {},
): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${opts.rels ?? ""}</Relationships>`,
  );
  for (const [name, content] of Object.entries(opts.parts ?? {}))
    zip.file(name, content);
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}<w:sectPr/></w:body></w:document>`,
  );
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
}

const TABLE = (cells: string, grid = 3) =>
  `<w:tbl><w:tblGrid>${'<w:gridCol w:w="1000"/>'.repeat(grid)}</w:tblGrid><w:tr>${cells}</w:tr></w:tbl>`;
const P = (text: string, rPr = "") =>
  `<w:p><w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ""}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

/** The body every check passes: a table with a span, an empty cell and a styled cell paragraph. */
const GOOD_BODY =
  P("Before") +
  TABLE(
    `<w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${P("Wide")}</w:tc>` +
      `<w:tc><w:p/></w:tc>`,
  ) +
  `<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:b/><w:bCs/><w:i/><w:iCs/><w:color w:val="FF0000"/><w:sz w:val="36"/><w:szCs w:val="36"/><w:rtl/></w:rPr><w:t xml:space="preserve">Big &amp; red</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>plain</w:t></w:r></w:p>` +
  `<w:p><w:r><w:br w:type="page"/></w:r></w:p>` +
  P("Second page");

describe("readDocxStructure", () => {
  it("POSITIVE: reads a hand-written body — paragraphs, a table with a span and an empty cell, every run property — exactly", async () => {
    const bytes = await docx(GOOD_BODY);
    expect(await docxStructureProblems(bytes)).toEqual([]);
    const body = await readDocxStructure(bytes);
    expect(body.blocks).toEqual([
      {
        kind: "p",
        runs: [{ text: "Before" }],
        drawing: false,
        pageBreak: false,
      },
      {
        kind: "tbl",
        gridCols: [1000, 1000, 1000],
        rows: [
          {
            cells: [
              {
                span: 2,
                blocks: [
                  {
                    kind: "p",
                    runs: [{ text: "Wide" }],
                    drawing: false,
                    pageBreak: false,
                  },
                ],
              },
              {
                span: 1,
                blocks: [
                  { kind: "p", runs: [], drawing: false, pageBreak: false },
                ],
              },
            ],
          },
        ],
      },
      {
        kind: "p",
        runs: [
          {
            text: "Big & red",
            fonts: "Arial",
            b: true,
            bCs: true,
            i: true,
            iCs: true,
            color: "FF0000",
            sz: 36,
            szCs: 36,
            rtl: true,
          },
          { text: "\t" },
          { text: "plain" },
        ],
        drawing: false,
        pageBreak: false,
      },
      { kind: "p", runs: [{ text: "" }], drawing: false, pageBreak: true },
      {
        kind: "p",
        runs: [{ text: "Second page" }],
        drawing: false,
        pageBreak: false,
      },
    ]);
    // INVERTED 2026-11-15 (#28 slice 2). HISTORY: until then this read
    // "Before\nWide\t\nBig & red\tplain" — the empty cell `<w:p/>` (no run)
    // added an empty cell and its tab. An empty SLOT now adds nothing: PDF
    // to Word writes one where poppler's row has no value, and poppler's
    // line has no tab for it. A cell with an empty-text RUN still keeps its
    // tab (the "an EMPTY SLOT (no run) skipped" test below).
    expect(docxPageTexts(body)).toEqual([
      "Before\nWide\nBig & red\tplain",
      "Second page",
    ]);
    expect(body.contentTypes.overrides["word/document.xml"]).toMatch(
      /document\.main\+xml$/,
    );
    expect(body.parts).toContain("word/document.xml");
  });

  it.each([
    [
      "a table cell with no paragraph",
      P("x") + TABLE(`<w:tc></w:tc>`, 1) + P("y"),
      /a table cell with no paragraph/,
    ],
    [
      "a row that does not span the grid",
      TABLE(`<w:tc>${P("a")}</w:tc><w:tc>${P("b")}</w:tc>`, 3) + P("y"),
      /spans 2 of 3 grid columns/,
    ],
    [
      "a grid wider than Word allows",
      TABLE(
        `<w:tc><w:tcPr><w:gridSpan w:val="64"/></w:tcPr>${P("a")}</w:tc>`,
        64,
      ) + P("y"),
      /64 grid columns/,
    ],
    [
      "a table directly before the section",
      P("x") + TABLE(`<w:tc>${P("a")}</w:tc>`, 1),
      /a table with no paragraph after it/,
    ],
    [
      "two tables side by side",
      TABLE(`<w:tc>${P("a")}</w:tc>`, 1) +
        TABLE(`<w:tc>${P("b")}</w:tc>`, 1) +
        P("y"),
      /two tables side by side/,
    ],
    ["a size of 0", P("x", '<w:sz w:val="0"/>'), /w:sz "0"/],
    ["a size past Word's", P("x", '<w:szCs w:val="3277"/>'), /w:szCs "3277"/],
    ["a fractional size", P("x", '<w:sz w:val="23.5"/>'), /w:sz "23.5"/],
    ["a colour by name", P("x", '<w:color w:val="red"/>'), /w:color "red"/],
    [
      "a colour in lower case",
      P("x", '<w:color w:val="ff0000"/>'),
      /w:color "ff0000"/,
    ],
    [
      "bold after size",
      P("x", '<w:sz w:val="24"/><w:b/>'),
      /out of schema order at <w:b>/,
    ],
    [
      "italic before bold",
      P("x", "<w:i/><w:b/>"),
      /out of schema order at <w:b>/,
    ],
    ["an element rPr cannot hold", P("x", "<w:jc/>"), /<w:jc> inside <w:rPr>/],
    ["mismatched tags", "<w:p><w:r></w:p></w:r>", /closes/],
    ["a bare ampersand", P("Tom & Jerry"), /bare "&"/],
    ["an unknown entity", P("&nbsp;"), /unknown entity/],
    ["an unbound prefix", "<v:shape/>" + P("x"), /unbound prefix/],
    [
      "a character XML cannot carry",
      P(`a${String.fromCharCode(1)}b`),
      /a character XML cannot carry/,
    ],
    ["a repeated attribute", '<w:p w:a="1" w:a="2"/>', /repeated attribute/],
  ] as const)("NEGATIVE: %s is a problem", async (_, body, why) => {
    const problems = await docxStructureProblems(await docx(body));
    expect(problems.join("\n")).toMatch(why);
  });

  it("NEGATIVE: a related part without a content type, or missing from the package, is a problem", async () => {
    const unregistered = await docx(P("x"), {
      rels: `<Relationship Id="rId9" Type="${R}/image" Target="media/image1.gif"/>`,
      parts: { "word/media/image1.gif": "GIF89a" },
    });
    expect((await docxStructureProblems(unregistered)).join("\n")).toMatch(
      /word\/media\/image1\.gif has no content type/,
    );
    const missing = await docx(P("x"), {
      rels: `<Relationship Id="rId9" Type="${R}/styles" Target="styles.xml"/>`,
    });
    expect((await docxStructureProblems(missing)).join("\n")).toMatch(
      /names word\/styles\.xml, which is not in the package/,
    );
    // An external target is not a part.
    const external = await docx(P("x"), {
      rels: `<Relationship Id="rId9" Type="${R}/hyperlink" Target="https://example.com/a.gif" TargetMode="External"/>`,
    });
    expect(await docxStructureProblems(external)).toEqual([]);
  });

  it("a file that is not a package is one problem, not a throw", async () => {
    expect(
      await docxStructureProblems(new TextEncoder().encode("not a zip")),
    ).toHaveLength(1);
  });
});

/**
 * The tokenizer replaces jsdom at runtime (jsdom is a dev dependency, not in
 * the worker image), so it is held to jsdom here: on each malformed control
 * BOTH refuse, and on well-formed XML both accept.
 */
describe("parseXml agrees with jsdom's XML parser", () => {
  const malformed = [
    "<a><b></a>",
    "<a>&nbsp;</a>",
    "<a>Tom & Jerry</a>",
    `<a>${String.fromCharCode(1)}</a>`,
    "<a b=1/>",
    '<a b="1" b="2"/>',
    "<p:a/>",
    "<a/><b/>",
    "<a>",
    "</a>",
    "text<a/>",
    '<a b="<"/>',
    "<a>&#0;</a>",
    "<1a/>",
  ];
  it.each(malformed)("both refuse %j", (xml) => {
    expect(xmlProblems(xml).length, "jsdom").toBeGreaterThan(0);
    expect(parseXml(xml).problems.length, "parseXml").toBeGreaterThan(0);
  });
  it.each([
    '<?xml version="1.0"?><a xmlns:p="urn:x"><p:b c="&amp;&#65;&#x42;"/>&lt;<!-- c --><![CDATA[<x>]]></a>',
    "<a>\n  <b/>\n</a>\n",
    '<a xml:space="preserve"> t </a>',
  ])("both accept %j", (xml) => {
    expect(xmlProblems(xml)).toEqual([]);
    expect(parseXml(xml).problems).toEqual([]);
  });
});

/**
 * HEALTH CHECK over every .docx the engine writes from the generated
 * fixtures (discovered, `@/tests/docx-word-corpus`): no structure problem,
 * and jsdom agrees every XML part is well-formed. The floors are the counts
 * on 2026-11-15; a corpus that shrinks fails here rather than passing
 * emptier.
 */
describe("the corpus the engine writes is clean", () => {
  it("every delivered .docx has no structure problem, and jsdom agrees on every part", async () => {
    expect(wordCorpusGenerators().length).toBeGreaterThanOrEqual(GENERATORS);
    const corpus = await wordCorpus();
    const delivered = corpus.filter((c) => c.docx);
    expect(delivered.length).toBeGreaterThanOrEqual(DELIVERED);
    for (const entry of delivered) {
      expect(await docxStructureProblems(entry.docx!), entry.name).toEqual([]);
      const zip = await JSZip.loadAsync(entry.docx!);
      for (const name of Object.keys(zip.files).filter((n) =>
        /\.(xml|rels)$/.test(n),
      )) {
        const xml = await zip.file(name)!.async("string");
        expect(xmlProblems(xml), `${entry.name}: ${name}`).toEqual([]);
        expect(parseXml(xml).problems, `${entry.name}: ${name}`).toEqual([]);
      }
      // And it reads: at least one page, at least one character.
      const pages = docxPageTexts(await readDocxStructure(entry.docx!));
      expect(pages.join("").trim().length, entry.name).toBeGreaterThan(0);
    }
  }, 300_000);
});

/** Counted 2026-11-15 on this tree (`wordCorpus`). */
const GENERATORS = 26;
const DELIVERED = 26;

/**
 * #28 slice 2 (tables), added 2026-11-15: PDF to Word now writes real Word
 * tables, so the table properties it writes — `w:tblPr` (width, borders,
 * fixed layout), each cell's `w:tcW` — are checked as Word reads them, each
 * with a negative control; and the read-back rule the engine's conservation
 * check stands on learns two things: an EMPTY SLOT (a cell whose paragraphs
 * have no run at all) adds no cell to its row's line, and a body paragraph
 * with no run at all (the separator after a table) adds no line.
 */
describe("tables as PDF to Word writes them (#28 slice 2)", () => {
  const BORDER = (
    side: string,
    attrs = 'w:val="single" w:sz="4" w:color="BFBFBF"',
  ) => `<w:${side} ${attrs}/>`;
  const BORDERS = ["top", "left", "bottom", "right", "insideH", "insideV"]
    .map((s) => BORDER(s))
    .join("");
  const TC = (w: number, inner: string, extra = "") =>
    `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/>${extra}</w:tcPr>${inner}</w:tc>`;
  const WRITTEN = (
    opts: {
      tblPr?: string;
      grid?: string;
      cells?: string;
    } = {},
  ) =>
    `<w:tbl><w:tblPr>${
      opts.tblPr ??
      `<w:tblW w:w="3000" w:type="dxa"/><w:tblBorders>${BORDERS}</w:tblBorders><w:tblLayout w:type="fixed"/>`
    }</w:tblPr><w:tblGrid>${
      opts.grid ?? '<w:gridCol w:w="1000"/><w:gridCol w:w="2000"/>'
    }</w:tblGrid><w:tr>${
      opts.cells ?? TC(1000, P("a")) + TC(2000, "<w:p></w:p>")
    }</w:tr></w:tbl><w:p></w:p>`;

  // Since 2026-12-27 (tables read from their drawn lines): two rows, the
  // first column's cell over both of them, the first cell with its own line.
  const MERGED = (
    opts: { start?: string; on?: string; inner?: string; tr?: string } = {},
  ) => {
    const side = (extra: string) => TC(1000, P("a"), extra);
    return (
      `<w:tbl><w:tblGrid><w:gridCol w:w="1000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
      `<w:tr><w:trPr>${opts.tr ?? '<w:trHeight w:val="600" w:hRule="atLeast"/>'}</w:trPr>${side(
        opts.start ??
          `<w:vMerge w:val="restart"/><w:tcBorders>${BORDER("top", 'w:val="nil"')}</w:tcBorders><w:shd w:val="clear" w:color="auto" w:fill="4472C4"/><w:vAlign w:val="center"/>`,
      )}${TC(2000, P("b"))}</w:tr>` +
      `<w:tr>${opts.on ?? TC(1000, opts.inner ?? "<w:p></w:p>", "<w:vMerge/>") + TC(2000, P("c"))}</w:tr></w:tbl><w:p></w:p>`
    );
  };

  it("POSITIVE: a merged cell, its own sides, its place and the row's height are read", async () => {
    const bytes = await docx(MERGED());
    expect(await docxStructureProblems(bytes)).toEqual([]);
    const [tbl] = (await readDocxStructure(bytes)).blocks;
    expect(tbl).toMatchObject({
      rows: [
        {
          height: 600,
          cells: [
            {
              merge: "start",
              vertical: "center",
              borders: { top: { val: "nil" } },
              fill: "4472C4",
            },
            {},
          ],
        },
        { cells: [{ merge: "on" }, {}] },
      ],
    });
  });

  it.each([
    [
      "a merged cell that goes on with no start",
      MERGED({ start: "" }),
      /a merged cell goes on at column 1 with no start/,
    ],
    [
      "one that goes on wider than it started",
      MERGED({
        on: TC(3000, "<w:p></w:p>", '<w:gridSpan w:val="2"/><w:vMerge/>'),
      }),
      /goes on at column 1 with no start/,
    ],
    [
      "one that goes on in another column",
      MERGED({
        on: TC(1000, P("x")) + TC(2000, "<w:p></w:p>", "<w:vMerge/>"),
      }),
      /goes on at column 2 with no start/,
    ],
    [
      "text in its hidden part",
      MERGED({ inner: P("lost") }),
      /text in the hidden part of a merged cell/,
    ],
    [
      "a merge of another name",
      MERGED({ start: '<w:vMerge w:val="yes"/>' }),
      /w:vMerge "yes"/,
    ],
    [
      "its sides before its merge",
      MERGED({
        start: `<w:tcBorders>${BORDER("top")}</w:tcBorders><w:vMerge w:val="restart"/>`,
      }),
      /<w:tcPr> children out of schema order at <w:vMerge>/,
    ],
    [
      "a side of a cell in no colour",
      MERGED({
        start: `<w:vMerge w:val="restart"/><w:tcBorders><w:top w:val="single" w:sz="4" w:color="red"/></w:tcBorders>`,
      }),
      /border top color "red"/,
    ],
    [
      "a shade in no colour",
      MERGED({
        start:
          '<w:vMerge w:val="restart"/><w:shd w:val="clear" w:color="auto" w:fill="blue"/>',
      }),
      /w:shd fill "blue"/,
    ],
    [
      "a shade under a pattern",
      MERGED({
        start:
          '<w:vMerge w:val="restart"/><w:shd w:val="pct50" w:color="auto" w:fill="4472C4"/>',
      }),
      /w:shd "pct50" "auto" is not a plain colour/,
    ],
    [
      "a shade before the cell's sides",
      MERGED({
        start: `<w:vMerge w:val="restart"/><w:shd w:val="clear" w:color="auto" w:fill="4472C4"/><w:tcBorders>${BORDER("top")}</w:tcBorders>`,
      }),
      /<w:tcPr> children out of schema order at <w:tcBorders>/,
    ],
    [
      "a place Word does not know",
      MERGED({
        start: '<w:vMerge w:val="restart"/><w:vAlign w:val="middle"/>',
      }),
      /w:vAlign "middle"/,
    ],
    [
      "an exact row height, which hides text",
      MERGED({ tr: '<w:trHeight w:val="600" w:hRule="exact"/>' }),
      /w:trHeight hRule "exact"/,
    ],
    [
      "a row height of nothing",
      MERGED({ tr: '<w:trHeight w:val="0" w:hRule="atLeast"/>' }),
      /w:trHeight "0"/,
    ],
    [
      "a row higher than Word takes",
      MERGED({ tr: '<w:trHeight w:val="31681" w:hRule="atLeast"/>' }),
      /w:trHeight 31681 is higher than Word takes/,
    ],
    [
      "words turned another way",
      MERGED({
        start:
          '<w:vMerge w:val="restart"/><w:textDirection w:val="lrTb"/><w:vAlign w:val="center"/>',
      }),
      /w:textDirection "lrTb"/,
    ],
  ])("refuses %s", async (_, body, problem) => {
    expect((await docxStructureProblems(await docx(body))).join("\n")).toMatch(
      problem,
    );
  });

  it("POSITIVE: the shape the writer emits has no problem, and its widths and borders are read", async () => {
    const bytes = await docx(WRITTEN());
    expect(await docxStructureProblems(bytes)).toEqual([]);
    const [tbl] = (await readDocxStructure(bytes)).blocks;
    expect(tbl).toMatchObject({
      kind: "tbl",
      gridCols: [1000, 2000],
      width: 3000,
      borders: {
        top: { val: "single", sz: 4, color: "BFBFBF" },
        insideV: { val: "single", sz: 4, color: "BFBFBF" },
      },
    });
    expect(
      tbl!.kind === "tbl" && tbl!.rows[0]!.cells.map((c) => c.width),
    ).toEqual([1000, 2000]);
  });

  it.each([
    [
      "a grid column of no width",
      WRITTEN({
        grid: '<w:gridCol w:w="0"/><w:gridCol w:w="3000"/>',
        tblPr: "",
      }),
      /w:gridCol w:w "0"/,
    ],
    [
      "a fractional grid column",
      WRITTEN({
        grid: '<w:gridCol w:w="1.5"/><w:gridCol w:w="3000"/>',
        tblPr: "",
      }),
      /w:gridCol w:w "1.5"/,
    ],
    [
      "a gridSpan that is not a number",
      TABLE(
        `<w:tc><w:tcPr><w:gridSpan w:val="x"/></w:tcPr>${P("a")}</w:tc>`,
        1,
      ) + P("y"),
      /w:gridSpan "x"/,
    ],
    [
      "a gridSpan of 0",
      TABLE(
        `<w:tc><w:tcPr><w:gridSpan w:val="0"/></w:tcPr>${P("a")}</w:tc>`,
        1,
      ) + P("y"),
      /w:gridSpan "0"/,
    ],
    [
      "tblPr children out of order",
      WRITTEN({
        tblPr: '<w:tblLayout w:type="fixed"/><w:tblW w:w="3000" w:type="dxa"/>',
      }),
      /<w:tblPr> children out of schema order at <w:tblW>/,
    ],
    [
      "an element tblPr cannot hold",
      WRITTEN({ tblPr: "<w:b/>" }),
      /<w:b> inside <w:tblPr>/,
    ],
    [
      "tcPr children out of order",
      WRITTEN({
        cells:
          TC(1000, P("a"), '<w:gridSpan w:val="1"/>').replace(
            '<w:tcPr><w:tcW w:w="1000" w:type="dxa"/><w:gridSpan w:val="1"/>',
            '<w:tcPr><w:gridSpan w:val="1"/><w:tcW w:w="1000" w:type="dxa"/>',
          ) + TC(2000, P("b")),
      }),
      /<w:tcPr> children out of schema order at <w:tcW>/,
    ],
    [
      "an element tcPr cannot hold",
      WRITTEN({ cells: TC(1000, P("a"), "<w:jc/>") + TC(2000, P("b")) }),
      /<w:jc> inside <w:tcPr>/,
    ],
    [
      "a cell width of an unknown type",
      WRITTEN({
        cells:
          TC(1000, P("a")).replace('w:type="dxa"', 'w:type="cm"') +
          TC(2000, P("b")),
      }),
      /w:tcW type "cm"/,
    ],
    [
      "a fractional cell width",
      WRITTEN({
        cells:
          TC(1000, P("a")).replace('w:w="1000"', 'w:w="999.5"') +
          TC(2000, P("b")),
      }),
      /w:tcW w "999.5"/,
    ],
    [
      "a dxa cell width that is not its columns'",
      WRITTEN({ cells: TC(1500, P("a")) + TC(2000, P("b")) }),
      /w:tcW 1500 is not its grid columns' 1000/,
    ],
    [
      "a table width that is not its grid's",
      WRITTEN({ tblPr: '<w:tblW w:w="2999" w:type="dxa"/>' }),
      /w:tblW 2999 is not its grid's 3000/,
    ],
    [
      "borders out of order",
      WRITTEN({
        tblPr: `<w:tblBorders>${BORDER("left")}${BORDER("top")}</w:tblBorders>`,
      }),
      /<w:tblBorders> children out of schema order at <w:top>/,
    ],
    [
      "a border style Word may not draw as written",
      WRITTEN({
        tblPr: `<w:tblBorders>${BORDER("top", 'w:val="wave" w:sz="4" w:color="BFBFBF"')}</w:tblBorders>`,
      }),
      /border top val "wave"/,
    ],
    [
      "a border too thick",
      WRITTEN({
        tblPr: `<w:tblBorders>${BORDER("top", 'w:val="single" w:sz="97" w:color="BFBFBF"')}</w:tblBorders>`,
      }),
      /border top sz "97"/,
    ],
    [
      "a border colour by name",
      WRITTEN({
        tblPr: `<w:tblBorders>${BORDER("top", 'w:val="single" w:sz="4" w:color="grey"')}</w:tblBorders>`,
      }),
      /border top color "grey"/,
    ],
  ] as const)("NEGATIVE: %s is a problem", async (_, body, why) => {
    const problems = await docxStructureProblems(await docx(body));
    expect(problems.join("\n")).toMatch(why);
  });

  it("a row reads as its cells in column order, an EMPTY SLOT (no run) skipped, a cell with an empty-text run kept", async () => {
    const body = await readDocxStructure(
      await docx(
        WRITTEN({
          grid: '<w:gridCol w:w="1000"/><w:gridCol w:w="1000"/><w:gridCol w:w="1000"/><w:gridCol w:w="1000"/>',
          tblPr: "",
          cells:
            TC(1000, P("a")) +
            TC(1000, "<w:p></w:p>") +
            // A cell made only of characters XML cannot carry: its run is
            // written, with no text. It keeps its tab.
            TC(1000, '<w:p><w:r><w:t xml:space="preserve"></w:t></w:r></w:p>') +
            TC(1000, P("b")),
        }),
      ),
    );
    expect(docxPageTexts(body)).toEqual(["a\t\tb"]);
  });

  it("a body paragraph with no run adds no line; one emptied of its runs' text still adds one", async () => {
    const zeroRuns = await readDocxStructure(
      await docx(P("x") + "<w:p></w:p>" + P("y")),
    );
    expect(docxPageTexts(zeroRuns)).toEqual(["x\ny"]);
    // The control: a REAL paragraph whose run lost its text is a line, so
    // the comparison against poppler's text still fails on it.
    const emptied = await readDocxStructure(
      await docx(
        P("x") +
          '<w:p><w:r><w:t xml:space="preserve"></w:t></w:r></w:p>' +
          P("y"),
      ),
    );
    expect(docxPageTexts(emptied)).toEqual(["x\n\ny"]);
  });
});

/**
 * How Word would lay the file out (audit wave 9, 2026-12-23). The checks
 * above ask whether Word can OPEN a table; a table whose last column was as
 * narrow as its text opened, passed all of them, and showed "12,863.0" with
 * the last "0" below it. The file is the real writer's, and each negative is
 * one edit to it.
 */
describe("docxLayoutProblems: a table Word opens and lays out badly", () => {
  const real = async () => {
    const flow = flowText(parseBboxFlow(SURROUNDED_INVOICE_BBOX));
    const doc = docxDocumentOf(flow, {
      pageCount: 0,
      pages: [],
      undecodedImages: 0,
      tooLargeImages: 0,
    });
    const table = doc.pages[0]!.filter((b) => b.kind === "table");
    // Two pages, each a table and nothing after it: the page break and the
    // paragraph after the document's last table are both in the file.
    return (await docxPackage({ ...doc, pages: [table, table] })).bytes;
  };
  const edited = async (edit: (xml: string) => string) => {
    const zip = await JSZip.loadAsync(await real());
    const xml = await zip.file("word/document.xml")!.async("string");
    const changed = edit(xml);
    if (changed === xml) throw new Error("the edit did not land");
    zip.file("word/document.xml", changed);
    return new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
  };
  const layoutOf = async (bytes: Uint8Array) =>
    docxLayoutProblems(await readDocxStructure(bytes));

  it("a table may stand out by its cells' white, and no further (2026-12-26)", () => {
    const table = (width: number, indent = 0): DocxBodyBlock => ({
      kind: "tbl",
      gridCols: [width],
      rows: [],
      indent,
      cellMargins: { left: 108, right: 108 },
    });
    const of = (textRight: number, width: number, indent?: number) =>
      docxLayoutProblems({
        textWidth: 9000,
        textRight,
        blocks: [table(width, indent)],
      });
    expect(of(1440, 9216)).toEqual([]);
    expect(of(1440, 9217)).toHaveLength(1);
    expect(of(1440, 9116, 100)).toEqual([]);
    expect(of(1440, 9117, 100)).toHaveLength(1);
    // Its border at least 18 points from the page's edge.
    expect(of(400, 9148)).toEqual([]);
    expect(of(400, 9149)).toHaveLength(1);
    expect(of(360, 9109)).toHaveLength(1);
  });

  it("a drawn table's cells may say their own lines, none tighter than 0.8 (2026-12-27)", () => {
    const table = (line: number, height?: number): DocxBodyBlock => ({
      kind: "tbl",
      gridCols: [2000],
      rows: [
        {
          ...(height === undefined ? {} : { height }),
          cells: [
            {
              span: 1,
              blocks: [
                {
                  kind: "p",
                  runs: [],
                  drawing: false,
                  pageBreak: false,
                  spacing: { before: 60, after: 0, line, lineRule: "auto" },
                },
              ],
            },
          ],
        },
      ],
      indent: 0,
      cellMargins: { left: 108, right: 108 },
    });
    const of = (line: number, height?: number) =>
      docxLayoutProblems({
        textWidth: 9000,
        textRight: 1440,
        blocks: [table(line, height)],
      });
    expect(of(192, 300)).toEqual([]);
    expect(of(191, 300)).toHaveLength(1);
    expect(of(240)).toHaveLength(1);
  });

  it("POSITIVE: the writer's own file has none, and the margins, the indent, the sides and the text area are read", async () => {
    const structure = await readDocxStructure(await real());
    expect(docxLayoutProblems(structure)).toEqual([]);
    const [tbl] = structure.blocks;
    expect(tbl).toMatchObject({
      kind: "tbl",
      indent: 0,
      cellMargins: { left: 108, right: 108 },
    });
    if (tbl!.kind !== "tbl") throw new Error("not a table");
    const amount = tbl!.rows[1]!.cells[4]!.blocks[0]!;
    expect(amount).toMatchObject({
      jc: "right",
      spacing: { before: 0, after: 0, line: 240, lineRule: "auto" },
    });
    expect(structure.textWidth).toBeGreaterThan(8000);
  });

  it.each([
    [
      "the last column as wide as its text",
      (xml: string) =>
        xml.replace(
          /<w:gridCol w:w="\d+"\/><\/w:tblGrid>/,
          () => '<w:gridCol w:w="900"/></w:tblGrid>',
        ),
      /^column 5 is too narrow for the figure in row \d+$/m,
    ],
    [
      "a table without cell margins",
      (xml: string) => xml.replace(/<w:tblCellMar>.*?<\/w:tblCellMar>/, ""),
      /does not name its cells' margins/,
    ],
    [
      "one side's margin alone",
      (xml: string) => xml.replace(/(<w:tblCellMar>)<w:left [^>]*\/>/, "$1"),
      /does not name its cells' margins/,
    ],
    [
      "a table past the right margin",
      (xml: string) =>
        xml.replace(/<w:gridCol w:w="\d+"\/>/, () => '<w:gridCol w:w="9000"/>'),
      /^a table \d+ wide on a text area of \d+$/m,
    ],
    [
      "a table moved left of the margin",
      (xml: string) => xml.replace('<w:tblInd w:w="0"', '<w:tblInd w:w="-108"'),
      /starts outside the page's margin/,
    ],
    [
      "a cell with Word's own spacing",
      (xml: string) =>
        xml.replace('w:after="0" w:line="240"', 'w:after="160" w:line="278"'),
      /^a cell with Word's own spacing \(row 1, column 1\)$/m,
    ],
    [
      "a page break a whole line tall",
      (xml: string) =>
        xml.replace(
          WORD_PAGE_BREAK,
          '<w:p><w:r><w:br w:type="page"/></w:r></w:p>',
        ),
      /a page break in a paragraph of its own/,
    ],
    [
      // ACCEPTED until 2026-12-26: a full page of a contract pushed it onto the
      // next page all the same, and left that one blank (read in desktop Word).
      "a page break one point tall",
      (xml: string) =>
        xml.replace(
          WORD_PAGE_BREAK,
          '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="20" w:lineRule="exact"/></w:pPr><w:r><w:br w:type="page"/></w:r></w:p>',
        ),
      /a page break in a paragraph of its own/,
    ],
    [
      "a last paragraph a whole line tall",
      (xml: string) =>
        xml.replace(`${TABLE_END}<w:sectPr>`, "<w:p></w:p><w:sectPr>"),
      /an empty line after the last table/,
    ],
  ])("NEGATIVE: %s", async (_, edit, why) => {
    const problems = await layoutOf(await edited(edit));
    expect(problems.join("\n")).toMatch(why);
  });

  it("is no reason to refuse the file: docxStructureProblems does not ask it", async () => {
    const bytes = await edited((xml) =>
      xml.replace(/<w:tblCellMar>.*?<\/w:tblCellMar>/, ""),
    );
    expect(await docxStructureProblems(bytes)).toEqual([]);
  });

  it.each([
    ["a side Word does not know", '<w:jc w:val="rigth"/>', /w:jc/],
    [
      "the side before the spacing",
      '<w:jc w:val="right"/><w:spacing w:after="0"/>',
      /schema order at <w:spacing>/,
    ],
    [
      "a line rule Word does not know",
      '<w:spacing w:line="240" w:lineRule="single"/>',
      /w:lineRule|w:spacing/,
    ],
    // 2026-12-26: the indents and tab stops of a placed paragraph.
    ["an indent in points", '<w:ind w:left="36.5"/>', /w:ind left "36.5"/],
    ["an indent past Word's limit", '<w:ind w:left="31681"/>', /w:ind left/],
    ["a negative hang", '<w:ind w:hanging="-20"/>', /w:ind hanging/],
    [
      "a first line set in and hung out",
      '<w:ind w:firstLine="20" w:hanging="20"/>',
      /both firstLine and hanging/,
    ],
    [
      "a tab stop of no kind",
      '<w:tabs><w:tab w:pos="720"/></w:tabs>',
      /a tab stop of kind ""/,
    ],
    [
      "a tab stop nowhere",
      '<w:tabs><w:tab w:val="left"/></w:tabs>',
      /a tab stop at ""/,
    ],
    [
      "tab stops out of order",
      '<w:tabs><w:tab w:val="left" w:pos="900"/><w:tab w:val="left" w:pos="720"/></w:tabs>',
      /tab stops out of order/,
    ],
    ["no tab stop in w:tabs", "<w:tabs></w:tabs>", /0 tab stops/],
    [
      "the indent before the tab stops",
      '<w:ind w:left="20"/><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs>',
      /schema order at <w:tabs>/,
    ],
  ])("NEGATIVE: %s is a problem for Word", async (_, ppr, why) => {
    const bytes = await docx(
      `<w:p><w:pPr>${ppr}</w:pPr><w:r><w:t>x</w:t></w:r></w:p>`,
    );
    expect((await docxStructureProblems(bytes)).join("\n")).toMatch(why);
  });

  it("w:pageBreakBefore starts a page, but not before the document's first paragraph, and not when it is off", async () => {
    const page = (ppr: string, text: string) =>
      `<w:p><w:pPr>${ppr}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const bytes = await docx(
      page("<w:pageBreakBefore/>", "one") +
        page('<w:pageBreakBefore w:val="0"/>', "still one") +
        page("<w:pageBreakBefore/>", "two") +
        '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' +
        P("three"),
    );
    expect(await docxStructureProblems(bytes)).toEqual([]);
    const body = await readDocxStructure(bytes);
    expect(docxPageTexts(body)).toEqual(["one\nstill one", "two", "three"]);
  });

  it("a paragraph's place is read as written (2026-12-26)", async () => {
    const bytes = await docx(
      '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/><w:tab w:val="right" w:pos="9000"/></w:tabs><w:spacing w:before="40" w:after="0" w:line="280" w:lineRule="atLeast"/><w:ind w:left="360" w:right="-20" w:hanging="360"/><w:jc w:val="both"/></w:pPr><w:r><w:rPr><w:spacing w:val="120"/></w:rPr><w:t>x</w:t></w:r></w:p>',
    );
    expect(await docxStructureProblems(bytes)).toEqual([]);
    expect((await readDocxStructure(bytes)).blocks[0]).toMatchObject({
      jc: "both",
      spacing: { before: 40, after: 0, line: 280, lineRule: "atLeast" },
      indents: { left: 360, right: -20, hanging: 360 },
      tabs: [
        { kind: "left", pos: 720 },
        { kind: "right", pos: 9000 },
      ],
      runs: [{ text: "x", spacing: 120 }],
    });
    const run = await docx(P("x", '<w:spacing w:val="wide"/>'));
    expect((await docxStructureProblems(run)).join()).toMatch(
      /w:spacing "wide"/,
    );
  });

  it.each([
    [{ left: 360, hanging: 720 }, [], /outside the page's margin/],
    [{ left: -20 }, [], /outside the page's margin/],
    [{ left: 5000, right: 4000 }, [], /no room for its words/],
    [{}, [{ kind: "left", pos: 9001 }], /tab stop past/],
    [{ left: 360, hanging: 360 }, [{ kind: "right", pos: 9000 }], null],
  ])("NEGATIVE: a paragraph placed badly: %j %j", (indents, tabs, why) => {
    const problems = docxLayoutProblems({
      textWidth: 9000,
      blocks: [
        {
          kind: "p",
          runs: [{ text: "x" }],
          drawing: false,
          pageBreak: false,
          indents,
          tabs,
        },
      ],
    });
    if (why) expect(problems.join()).toMatch(why);
    else expect(problems).toEqual([]);
  });

  it("every .docx of the corpus is laid out without a problem", async () => {
    let tables = 0;
    for (const entry of await wordCorpus()) {
      if (!entry.docx) continue;
      const structure = await readDocxStructure(entry.docx);
      tables += structure.blocks.filter((b) => b.kind === "tbl").length;
      expect(docxLayoutProblems(structure), entry.name).toEqual([]);
    }
    expect(tables).toBeGreaterThanOrEqual(5);
  }, 300_000);
});

describe("w:rFonts as the reader reads it (#28 slice 4, 2026-11-15)", () => {
  it("reads ascii, hAnsi, cs and eastAsia each as written, and names every other attribute", async () => {
    const body = await readDocxStructure(
      await docx(
        P(
          "x",
          '<w:rFonts w:hint="eastAsia" w:ascii="Arial" w:hAnsi="Georgia" w:eastAsia="SimSun" w:cs="Mangal" w:asciiTheme="minorHAnsi"/>',
        ) + P("y", '<w:rFonts w:ascii="Arial"/>'),
      ),
    );
    const runs = body.blocks.flatMap((b) => (b.kind === "p" ? b.runs : []));
    expect(runs[0]).toEqual({
      text: "x",
      fonts: "Arial",
      fontsHAnsi: "Georgia",
      fontsCs: "Mangal",
      fontsEastAsia: "SimSun",
      fontsOther: ["w:hint", "w:asciiTheme"],
    });
    expect(runs[1]).toEqual({ text: "y", fonts: "Arial" });
  });

  it("w:rFonts after w:b is a problem (CT_RPr order); first is not", async () => {
    await expect(
      docxStructureProblems(
        await docx(P("x", '<w:b/><w:rFonts w:ascii="Arial"/>')),
      ),
    ).resolves.toEqual([
      expect.stringMatching(/out of schema order at <w:rFonts>/),
    ]);
    await expect(
      docxStructureProblems(
        await docx(P("x", '<w:rFonts w:ascii="Arial"/><w:b/>')),
      ),
    ).resolves.toEqual([]);
  });
});
