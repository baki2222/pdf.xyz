/**
 * A Word document and a PowerPoint deck whose STRUCTURE a proof can read back
 * out of the PDF LibreOffice makes from them (audit wave 2 word-to-pdf#7 and
 * powerpoint-to-pdf#5): headings at three levels and a web link in the one,
 * titled slides, a web link and a slide-to-slide link in the other.
 *
 * Built part by part, like `pptx-fixture.ts`, so no binary fixture is checked
 * in. The in-image proof (`pnpm worker:office-input-proof`) and the
 * production proof (`pnpm worker:prove-tools`) convert the same bytes.
 */
import JSZip from "jszip";
import type { ExpectedStructure } from "@/lib/workers/office-conversion/structure-proof";
import type { WordPdfType } from "@/lib/workers/office-conversion/word-export";
import { pptxPackage } from "@/lib/workers/pdf-office-export/pptx-package";

const DECL = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const CT = "http://schemas.openxmlformats.org/package/2006/content-types";
const WML = "application/vnd.openxmlformats-officedocument.wordprocessingml";

/** What the document says, in order, and how deep each heading is. */
export const STRUCTURED_DOC = {
  headings: [
    { level: 1, text: "Harbour report" },
    { level: 2, text: "Tides in winter" },
    { level: 3, text: "Spring tide figures" },
    { level: 1, text: "Closing remarks" },
  ],
  link: "https://example.com/harbour",
  /** Where the drawn shape links, in a fixture that has one. */
  shapeLink: "https://example.com/shape",
  /** The heading (0-based) that starts page 2 and that a link jumps to. */
  linksToHeading: 3,
} as const;

/**
 * A .docx as Word writes one: heading styles at three levels, a web link in
 * Word's own Hyperlink character style, and a link to a heading on page 2.
 *
 * The Hyperlink style matters. Measured in the worker image on 2026-12-23
 * (LibreOffice 7.4.7.2): the same link in a run with NO character style came
 * out of a .docx as plain text, with no link annotation. Word applies the
 * style when it makes a link, and clearing the text's formatting takes it off
 * again. `linkStyle: false` colours and underlines the links directly
 * instead, as some other programs do; both links are then lost.
 * `shapeLink: true` adds a rectangle with a link of its own, in the markup
 * desktop Word 16 wrote for one; that link is lost too, from Word's own .docx
 * and .doc alike. `topLink: true` adds a styled link to Word's built-in "Top of
 * the Document" on page 2, which Word writes as the anchor `_top` with no such
 * bookmark in the file; it is lost, from .docx, .doc, .odt and .rtf saved by
 * desktop Word 16 alike (review). The page says all three, and the image proof
 * holds them.
 */
export async function structuredDocx({
  linkStyle = true,
  shapeLink = false,
  topLink = false,
}: {
  linkStyle?: boolean;
  shapeLink?: boolean;
  topLink?: boolean;
} = {}): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `${DECL}<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${WML}.styles+xml"/></Types>`,
  );
  zip.file(
    "_rels/.rels",
    `${DECL}<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`,
  );
  zip.file(
    "word/_rels/document.xml.rels",
    `${DECL}<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${R}/hyperlink" Target="${STRUCTURED_DOC.link}" TargetMode="External"/>${
      shapeLink
        ? `<Relationship Id="rId3" Type="${R}/hyperlink" Target="${STRUCTURED_DOC.shapeLink}" TargetMode="External"/>`
        : ""
    }</Relationships>`,
  );
  const heading = (level: number) =>
    `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${36 - level * 4}"/></w:rPr></w:style>`;
  const hyperlink = `<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>`;
  zip.file(
    "word/styles.xml",
    `${DECL}<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${[1, 2, 3].map(heading).join("")}${hyperlink}</w:styles>`,
  );
  const look = linkStyle
    ? `<w:rStyle w:val="Hyperlink"/>`
    : `<w:color w:val="1155cc"/><w:u w:val="single"/>`;
  const run = (text: string) =>
    `<w:r><w:rPr>${look}</w:rPr><w:t>${text}</w:t></w:r>`;
  const WP =
    "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing";
  const WPS =
    "http://schemas.microsoft.com/office/word/2010/wordprocessingShape";
  const DML = "http://schemas.openxmlformats.org/drawingml/2006/main";
  const shape = shapeLink
    ? `<w:p><w:r><w:drawing><wp:anchor xmlns:wp="${WP}" distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="251659264" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:posOffset>1625600</wp:posOffset></wp:positionH><wp:positionV relativeFrom="paragraph"><wp:posOffset>300000</wp:posOffset></wp:positionV><wp:extent cx="1524000" cy="508000"/><wp:wrapNone/><wp:docPr id="7" name="Rectangle 1"><a:hlinkClick xmlns:a="${DML}" r:id="rId3"/></wp:docPr><wp:cNvGraphicFramePr/><a:graphic xmlns:a="${DML}"><a:graphicData uri="${WPS}"><wps:wsp xmlns:wps="${WPS}"><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1524000" cy="508000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="4472C4"/></a:solidFill></wps:spPr><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p>`
    : "";
  const target = STRUCTURED_DOC.linksToHeading;
  const body = STRUCTURED_DOC.headings
    .map((h, i) => {
      const jump = i === target;
      const links =
        i === 0
          ? `<w:hyperlink r:id="rId2">${run("harbour website")}</w:hyperlink><w:r><w:t xml:space="preserve"> and </w:t></w:r><w:hyperlink w:anchor="closing">${run("the closing")}</w:hyperlink>`
          : jump && topLink
            ? `<w:hyperlink w:anchor="_top" w:history="1">${run("back to top")}</w:hyperlink>`
            : "";
      return `<w:p><w:pPr><w:pStyle w:val="Heading${h.level}"/>${jump ? "<w:pageBreakBefore/>" : ""}</w:pPr>${jump ? '<w:bookmarkStart w:id="1" w:name="closing"/>' : ""}<w:r><w:t>${h.text}</w:t></w:r>${jump ? '<w:bookmarkEnd w:id="1"/>' : ""}</w:p><w:p><w:r><w:t xml:space="preserve">Body paragraph ${i + 1}. </w:t></w:r>${links}</w:p>`;
    })
    .join("");
  zip.file(
    "word/document.xml",
    `${DECL}<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${shape}${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`,
  );
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

/**
 * The same headings and web link as Rich Text, the way Word writes them: a
 * style sheet whose heading styles name an outline level, and a HYPERLINK
 * field in the Hyperlink character style.
 */
export function structuredRtf(): Uint8Array {
  const styles = [1, 2, 3]
    .map(
      (n) =>
        `{\\s${n}\\sb240\\keepn\\outlinelevel${n - 1}\\b\\fs${36 - n * 4}\\sbasedon0\\snext0 heading ${n};}`,
    )
    .join("");
  const field = `{\\field{\\*\\fldinst {HYPERLINK "${STRUCTURED_DOC.link}"}}{\\fldrslt {\\cs10\\ul\\cf1 harbour website}}}`;
  const body = STRUCTURED_DOC.headings
    .map(
      (h, i) =>
        `\\pard\\plain\\s${h.level}\\sb240\\keepn\\outlinelevel${h.level - 1}\\b\\fs${36 - h.level * 4} ${h.text}\\par\\pard\\plain\\fs24 Body paragraph ${i + 1}. ${i === 0 ? field : ""}\\par`,
    )
    .join("");
  return new TextEncoder().encode(
    `{\\rtf1\\ansi\\deff0{\\fonttbl{\\f0 Times New Roman;}}{\\colortbl;\\red5\\green99\\blue193;}{\\stylesheet{\\s0 Normal;}${styles}{\\*\\cs10\\additive\\ul\\cf1 Hyperlink;}}${body}}`,
  );
}

/**
 * `structuredDocx({ linkStyle: false })` as a plain PDF: everything but its
 * links. The page says so; if a later LibreOffice keeps them, the image proof
 * fails here and the page can promise more.
 */
export function expectedWithoutLinkStyle(): ExpectedStructure {
  return { ...expectedWordStructure(null), webLinks: [], pageLinks: [] };
}

/** The deck: every slide's title, the web link, and the slide linked to. */
export const LINKED_DECK = {
  titles: ["Opening slide", "Budget slide", "Thank you slide"],
  link: "https://example.com/deck",
  /** Slide 1 carries a link to this slide (0-based). */
  linksToSlide: 2,
} as const;

/**
 * PowerPoint's slide-show actions that words can be linked to: the name in
 * PowerPoint's own dialog, and what it writes. Read from a deck desktop
 * PowerPoint 16 saved, 2026-12-23. Every one is dead in the PDF on words. On
 * a shape, the first four worked in that deck, which had no hidden slide.
 */
export const SHOW_ACTIONS = [
  { name: "First Slide", jump: "firstslide" },
  { name: "Last Slide", jump: "lastslide" },
  { name: "Next Slide", jump: "nextslide" },
  { name: "Previous Slide", jump: "previousslide" },
  { name: "Last Slide Viewed", jump: "lastslideviewed" },
  { name: "End Show", jump: "endshow" },
] as const;

export interface LinkedDeckOptions {
  /** 0-based slide to mark hidden, as PowerPoint's Hide Slide does. */
  hidden?: number;
  /** 0-based slide the link on slide 1 goes to. */
  linksTo?: number;
  /** Link words to each of {@link SHOW_ACTIONS}, not to a named slide. */
  showActions?: boolean;
}

/** A .pptx with three titled slides, a web link and a slide-to-slide link. */
export async function linkedDeckPptx({
  hidden,
  linksTo = LINKED_DECK.linksToSlide,
  showActions = false,
}: LinkedDeckOptions = {}): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(
    await pptxPackage({
      width: 12_192_000,
      height: 6_858_000,
      slides: LINKED_DECK.titles.map((name) => ({ name, shapes: [] })),
    }),
  );
  const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
  const P = "http://schemas.openxmlformats.org/presentationml/2006/main";
  const group = `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>`;
  const box = (id: number, name: string, y: number, ph: string, run: string) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr/><p:nvPr>${ph}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="600000" y="${y}"/><a:ext cx="10000000" cy="900000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p>${run}</a:p></p:txBody></p:sp>`;
  const run = (text: string, click = "") =>
    `<a:r><a:rPr lang="en-US" sz="2400">${click}</a:rPr><a:t>${text}</a:t></a:r>`;
  LINKED_DECK.titles.forEach((title, i) => {
    const links =
      i === 0
        ? box(
            3,
            "Web",
            2_500_000,
            "",
            run("deck website", `<a:hlinkClick r:id="rId2"/>`),
          ) +
          box(
            4,
            "Jump",
            3_800_000,
            "",
            showActions
              ? SHOW_ACTIONS.map(({ name, jump }) =>
                  run(
                    `${name} `,
                    `<a:hlinkClick r:id="" action="ppaction://hlinkshowjump?jump=${jump}"/>`,
                  ),
                ).join("")
              : run(
                  "go to the end",
                  `<a:hlinkClick r:id="rId3" action="ppaction://hlinksldjump"/>`,
                ),
          )
        : "";
    zip.file(
      `ppt/slides/slide${i + 1}.xml`,
      `${DECL}<p:sld xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}"${i === hidden ? ' show="0"' : ""}><p:cSld><p:spTree>${group}${box(2, "Title", 600_000, `<p:ph type="title"/>`, run(title))}${links}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
    );
    zip.file(
      `ppt/slides/_rels/slide${i + 1}.xml.rels`,
      `${DECL}<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>${
        i === 0
          ? `<Relationship Id="rId2" Type="${R}/hyperlink" Target="${LINKED_DECK.link}" TargetMode="External"/><Relationship Id="rId3" Type="${R}/slide" Target="slide${linksTo + 1}.xml"/>`
          : ""
      }</Relationships>`,
    );
  });
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

/**
 * What a PDF of {@link structuredDocx} (or, with no link inside the document,
 * {@link structuredRtf}) must carry for each PDF type. Measured in the worker
 * image on 2026-12-23, LibreOffice 7.4.7.2, for .docx, .doc, .odt and .rtf.
 */
export function expectedWordStructure(
  type: WordPdfType | null,
  source: "docx" | "rtf" = "docx",
): ExpectedStructure {
  return {
    bookmarks: STRUCTURED_DOC.headings.map((h) => ({
      title: h.text,
      depth: h.level,
    })),
    webLinks: [STRUCTURED_DOC.link],
    pageLinks: source === "docx" ? [1] : [],
    tags: type ? ["H1", "H2", "H3", "Link", "Standard"] : null,
    pdfa: type === "pdfa-2b",
  };
}

/**
 * What a PDF of {@link linkedDeckPptx} must carry. `titles` are the
 * bookmarks: a .pptx keeps its slide titles, while a .ppt's are "Slide 1",
 * "Slide 2" and so on (measured the same day).
 */
export function expectedDeckStructure(
  titles: readonly string[] = LINKED_DECK.titles,
): ExpectedStructure {
  return {
    bookmarks: titles.map((title) => ({ title, depth: 1 })),
    webLinks: [LINKED_DECK.link],
    pageLinks: [LINKED_DECK.linksToSlide],
    tags: null,
    pdfa: false,
  };
}

/**
 * Which slide links live and which do not, as the PowerPoint to PDF page says
 * (review, 2026-12-23). A dead one is a link with an address that opens
 * nothing. Measured in the worker image, LibreOffice 7.4.7.2.
 */
export const DECK_LINK_CASES: readonly {
  label: string;
  deck: LinkedDeckOptions;
  includeHidden?: boolean;
  expected: ExpectedStructure;
}[] = [
  {
    label: "link past a hidden slide",
    deck: { hidden: 1 },
    expected: deckLinks([0, 2], [LINKED_DECK.link, ""], []),
  },
  {
    label: "link to a hidden slide",
    deck: { hidden: 2 },
    expected: deckLinks([0, 1], [LINKED_DECK.link, ""], []),
  },
  {
    label: "link to a slide before the hidden one",
    deck: { hidden: 2, linksTo: 1 },
    expected: deckLinks([0, 1], [LINKED_DECK.link], [1]),
  },
  {
    label: "link past a hidden slide, hidden slides included",
    deck: { hidden: 1 },
    includeHidden: true,
    expected: deckLinks([0, 1, 2], [LINKED_DECK.link], [2]),
  },
  {
    label: "link to a hidden slide, hidden slides included",
    deck: { hidden: 2 },
    includeHidden: true,
    expected: deckLinks([0, 1, 2], [LINKED_DECK.link], [2]),
  },
  {
    label: "words linked to slide-show actions",
    deck: { showActions: true },
    expected: deckLinks(
      [0, 1, 2],
      [
        LINKED_DECK.link,
        ...SHOW_ACTIONS.map(({ jump }) => `#action?jump=${jump}`),
      ],
      [],
    ),
  },
];

function deckLinks(
  slides: readonly number[],
  webLinks: readonly string[],
  pageLinks: readonly number[],
): ExpectedStructure {
  return {
    ...expectedDeckStructure(slides.map((i) => LINKED_DECK.titles[i]!)),
    webLinks,
    pageLinks,
  };
}
