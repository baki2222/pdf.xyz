/**
 * The PresentationML package PDF to PowerPoint writes: one slide per PDF page,
 * each holding that page's pictures and text boxes, in the page's paint order.
 *
 * What shipped before 2026-09-27 was a `presentation.xml` listing slides and
 * nothing else — no slide master, layout or theme, no slide size, empty
 * `nvSpPr`/`nvGrpSpPr`, and a textless page's `txBody` with no paragraph.
 * PowerPoint refused every deck it produced as "corrupted and unreadable".
 * A deck needs the whole chain PowerPoint walks before it draws a slide:
 *
 *   presentation ─┬─ slideMaster ─┬─ slideLayout ←── every slide
 *                 │               └─ theme
 *                 └─ theme
 *
 * From 2026-09-27 to 2026-10-10 each slide held ONE text box of the page's
 * `pdftotext -layout` lines on a fixed 16:9 slide, and no pictures (vendored
 * as `src/tests/pptx-text-only-2026-10-10.ts`, the fidelity instrument's
 * negative control). Since 2026-10-10 a slide is a list of shapes: pictures
 * (`p:pic`, each its own media part, deduplicated by key) and positioned text
 * boxes (`p:sp`, with each line's font, size and colour). Since 2026-12-26 plain
 * drawing is shapes too (`p:sp` with a fill and a border, `p:cxnSp` for a
 * line), and a page's one-colour background is the slide's. The slide size is
 * the deck's, chosen by the caller (`./deck-from-scan`). Until 2026-12-23
 * every box held one line; since then a box may hold a paragraph that wraps
 * (`PptxTextBox.wrap`), a run or an area may carry a web link (an external
 * hyperlink relationship), and `docProps/core.xml` carries the PDF's title,
 * author, subject and keywords when it has any.
 *
 * The master/layout/theme shapes follow the hand-built deck the
 * powerpoint-to-pdf proof converts (`src/tests/pptx-fixture.ts`), which
 * PowerPoint and LibreOffice both open; that deck stays an independent copy
 * because it is the positive control for the checker these decks are tested
 * with (`./validate-ooxml`). A second checker, `./pptx-inspect`, reads every
 * deck this writes before the engine delivers it — pictures included: the
 * blip's relationship, its type and the media part's content type.
 *
 * Every per-slide name — part, content-type override, relationship id, slide
 * id — keys on the slide's POSITION. The part used to be named after the page
 * number and everything pointing at it after the position.
 */
import JSZip from "jszip";
import { xmlEscape } from "../ooxml/sheet-cells";

const P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";
const CT = "http://schemas.openxmlformats.org/package/2006/content-types";
const PML_CT = "application/vnd.openxmlformats-officedocument.presentationml";
const XML_DECL = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
const NS = `xmlns:a="${A}" xmlns:r="${R}" xmlns:p="${P}"`;

/** `ST_SlideSizeCoordinate`: PowerPoint refuses a slide size outside this. */
export const SLIDE_SIZE_MIN_EMU = 914_400;
export const SLIDE_SIZE_MAX_EMU = 51_206_400;
export const EMU_PER_POINT = 12_700;

/** The media types a picture may carry, by file extension. */
export const MEDIA_CONTENT_TYPES = {
  png: "image/png",
  jpeg: "image/jpeg",
} as const;
export type MediaExt = keyof typeof MEDIA_CONTENT_TYPES;

/** Position and size in EMU; rotation clockwise in 60,000ths of a degree. */
export interface Xfrm {
  x: number;
  y: number;
  cx: number;
  cy: number;
  rot?: number;
  flipH?: boolean;
  flipV?: boolean;
}

export interface PptxMedia {
  /** Identical keys share one media part. */
  key: string;
  bytes: Uint8Array;
  ext: MediaExt;
}

export interface PptxPicture {
  kind: "picture";
  name: string;
  /** Alternative text, read by screen readers. */
  descr?: string;
  media: PptxMedia;
  xfrm: Xfrm;
  /** srcRect, in 1/1000ths of a percent cut from each side. */
  crop?: { l: number; t: number; r: number; b: number };
}

export interface PptxRun {
  text: string;
  /** Typeface for latin, east-Asian and complex scripts alike. */
  typeface: string;
  /** DrawingML pitchFamily: 18 serif, 34 sans, 49 monospace. */
  pitchFamily: number;
  /** Hundredths of a point, 100–400000. */
  sz: number;
  bold: boolean;
  italic: boolean;
  /** "RRGGBB"; null leaves the theme's text colour. */
  color: string | null;
  /** 0–100000. */
  alpha?: number;
  /** Spacing added after each character, in hundredths of a point. */
  spc?: number;
  /** Text kept and selectable, drawn with no fill (an OCR layer). */
  invisible?: boolean;
  /** Where the words link to: an absolute http, https or mailto address. */
  href?: string;
  /** As a language tag; absent, English. */
  language?: string;
}

export interface PptxTextBox {
  kind: "text";
  name: string;
  xfrm: Xfrm;
  paragraphs: PptxRun[][];
  /**
   * Set for a paragraph: the text wraps at the box's width, on lines
   * `lineSpacing` hundredths of a point apart. Absent, the box holds one line
   * and is sized to it.
   */
  wrap?: { lineSpacing: number };
  /**
   * It reads from the right, and is held at the box's right edge: `algn` names
   * the side itself, whichever way the text runs (PowerPoint 16, 2026-12-27).
   */
  fromRight?: boolean;
}

/**
 * A clear area that opens a web page: a link in the PDF with no words of its
 * own to carry it (over a picture, or a page that is one picture).
 */
export interface PptxLinkArea {
  kind: "link";
  name: string;
  href: string;
  xfrm: Xfrm;
}

/** A box, an oval or a line: what a visitor recolours and moves. */
export interface PptxDrawing {
  kind: "drawing";
  name: string;
  /** A line runs from corner to corner of its box: `flipV` when it rises. */
  geom: "rect" | "roundRect" | "ellipse" | "line";
  xfrm: Xfrm;
  /** `roundRect`: the corners' radius as a share of the short side, 0 to 0.5. */
  corner?: number;
  fill: PptxPaint | null;
  stroke: PptxPen | null;
}
export interface PptxPaint {
  /** "RRGGBB". */
  color: string;
  /** 0 to 1. */
  alpha: number;
}
export interface PptxPen extends PptxPaint {
  /** In points. */
  width: number;
  cap: "flat" | "round" | "square";
  join: "miter" | "round" | "bevel";
  miterLimit: number;
}

export type PptxShape = PptxPicture | PptxTextBox | PptxLinkArea | PptxDrawing;

export interface PptxSlide {
  /** Shown in PowerPoint's selection pane as the slide's first shape names. */
  name: string;
  /** "RRGGBB"; absent, the slide is the theme's white. */
  background?: string;
  /** Bottom first: the order the page painted them. */
  shapes: readonly PptxShape[];
}

/** What `docProps/core.xml` says of the document. */
export interface PptxProperties {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
}

export interface PptxDeck {
  /** Slide size in EMU, within `ST_SlideSizeCoordinate`. */
  width: number;
  height: number;
  slides: readonly PptxSlide[];
  properties?: PptxProperties;
}

const int = (v: number) => Math.round(v);

function xfrmXml(x: Xfrm): string {
  const attrs = [
    x.rot ? ` rot="${int(x.rot)}"` : "",
    x.flipH ? ` flipH="1"` : "",
    x.flipV ? ` flipV="1"` : "",
  ].join("");
  return `<a:xfrm${attrs}><a:off x="${int(x.x)}" y="${int(x.y)}"/><a:ext cx="${Math.max(1, int(x.cx))}" cy="${Math.max(1, int(x.cy))}"/></a:xfrm>`;
}

/** Gives the relationship id a slide's hyperlink to `href` has. */
type LinkRel = (href: string) => string;

/**
 * The words keep the colour the PDF gave them: without this extension
 * PowerPoint paints a linked run in the theme's hyperlink colour. (It still
 * underlines the run.)
 */
const KEEP_LINK_COLOR = `<a:extLst><a:ext uri="{A12FA001-AC4F-418D-AE19-62706E023703}"><ahyp:hlinkClr xmlns:ahyp="http://schemas.microsoft.com/office/drawing/2018/hyperlinkcolor" val="tx"/></a:ext></a:extLst>`;

function runXml(run: PptxRun, link: LinkRel): string {
  const fill = run.invisible
    ? "<a:noFill/>"
    : run.color
      ? `<a:solidFill><a:srgbClr val="${run.color}">${
          run.alpha !== undefined && run.alpha < 100_000
            ? `<a:alpha val="${int(run.alpha)}"/>`
            : ""
        }</a:srgbClr></a:solidFill>`
      : "";
  const face = xmlEscape(run.typeface);
  const font = `<a:latin typeface="${face}" pitchFamily="${run.pitchFamily}" charset="0"/><a:ea typeface="${face}"/><a:cs typeface="${face}"/>`;
  const spc = run.spc ? ` spc="${int(run.spc)}"` : "";
  const click = run.href
    ? `<a:hlinkClick r:id="${link(run.href)}">${KEEP_LINK_COLOR}</a:hlinkClick>`
    : "";
  return `<a:r><a:rPr lang="${run.language ?? "en-US"}" sz="${int(run.sz)}" b="${run.bold ? 1 : 0}" i="${run.italic ? 1 : 0}"${spc} dirty="0">${fill}${font}${click}</a:rPr><a:t>${xmlEscape(run.text)}</a:t></a:r>`;
}

function textBoxXml(box: PptxTextBox, id: number, link: LinkRel): string {
  const spacing = box.wrap
    ? `<a:pPr><a:lnSpc><a:spcPts val="${int(box.wrap.lineSpacing)}"/></a:lnSpc></a:pPr>`
    : box.fromRight
      ? '<a:pPr algn="r" rtl="1"/>'
      : "";
  // The schema needs at least one paragraph in every text body.
  const paragraphs =
    box.paragraphs.length > 0
      ? box.paragraphs
          .map(
            (runs) =>
              `<a:p>${spacing}${runs.map((run) => runXml(run, link)).join("")}<a:endParaRPr lang="en-US" sz="${int(runs[0]?.sz ?? 1800)}" dirty="0"/></a:p>`,
          )
          .join("")
      : `<a:p><a:endParaRPr lang="en-US" dirty="0"/></a:p>`;
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xmlEscape(box.name)}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrmXml(box.xfrm)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="${box.wrap ? "square" : "none"}" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="t"><a:spAutoFit/></a:bodyPr><a:lstStyle/>${paragraphs}</p:txBody></p:sp>`;
}

/** Filled, wholly transparent: PowerPoint does not click an unfilled shape. */
function linkAreaXml(area: PptxLinkArea, id: number, link: LinkRel): string {
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${xmlEscape(area.name)}" descr="${xmlEscape(area.href)}"><a:hlinkClick r:id="${link(area.href)}"/></p:cNvPr><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrmXml(area.xfrm)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FFFFFF"><a:alpha val="0"/></a:srgbClr></a:solidFill><a:ln><a:noFill/></a:ln></p:spPr></p:sp>`;
}

const paintXml = ({ color, alpha }: PptxPaint) =>
  `<a:solidFill><a:srgbClr val="${color}">${
    alpha < 0.999 ? `<a:alpha val="${int(alpha * 100_000)}"/>` : ""
  }</a:srgbClr></a:solidFill>`;

/** `ST_LineWidth`: up to 1584 points. */
const MAX_LINE_EMU = 20_116_800;

function penXml(pen: PptxPen): string {
  const width = Math.min(MAX_LINE_EMU, int(pen.width * EMU_PER_POINT));
  const cap = { flat: "flat", round: "rnd", square: "sq" }[pen.cap];
  const join =
    pen.join === "miter"
      ? `<a:miter lim="${int(Math.min(pen.miterLimit, 1_000) * 100_000)}"/>`
      : `<a:${pen.join}/>`;
  return `<a:ln w="${width}" cap="${cap}">${paintXml(pen)}<a:prstDash val="solid"/>${join}</a:ln>`;
}

function drawingXml(d: PptxDrawing, id: number): string {
  const corner =
    d.corner === undefined
      ? ""
      : `<a:gd name="adj" fmla="val ${int(Math.min(0.5, d.corner) * 100_000)}"/>`;
  const line = d.stroke ? penXml(d.stroke) : "<a:ln><a:noFill/></a:ln>";
  const fill =
    d.geom === "line" ? "" : d.fill ? paintXml(d.fill) : "<a:noFill/>";
  const look = `<p:spPr>${xfrmXml(d.xfrm)}<a:prstGeom prst="${d.geom}"><a:avLst>${corner}</a:avLst></a:prstGeom>${fill}${line}</p:spPr>`;
  const name = `<p:cNvPr id="${id}" name="${xmlEscape(d.name)}"/>`;
  return d.geom === "line"
    ? `<p:cxnSp><p:nvCxnSpPr>${name}<p:cNvCxnSpPr/><p:nvPr/></p:nvCxnSpPr>${look}</p:cxnSp>`
    : `<p:sp><p:nvSpPr>${name}<p:cNvSpPr/><p:nvPr/></p:nvSpPr>${look}</p:sp>`;
}

function backgroundXml(color: string | undefined): string {
  return color
    ? `<p:bg><p:bgPr>${paintXml({ color, alpha: 1 })}<a:effectLst/></p:bgPr></p:bg>`
    : "";
}

function pictureXml(pic: PptxPicture, id: number, rel: string): string {
  const crop = pic.crop
    ? `<a:srcRect l="${int(pic.crop.l)}" t="${int(pic.crop.t)}" r="${int(pic.crop.r)}" b="${int(pic.crop.b)}"/>`
    : "";
  const descr = pic.descr ? ` descr="${xmlEscape(pic.descr)}"` : "";
  return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${xmlEscape(pic.name)}"${descr}/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${rel}"/>${crop}<a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrmXml(pic.xfrm)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
}

/** The shape tree's own required header: `nvGrpSpPr` then `grpSpPr`. */
function groupProperties(): string {
  return `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>`;
}

interface Rel {
  id: string;
  /** The last segment of an office relationship type, or a whole type URI. */
  type: string;
  target: string;
  external?: boolean;
}

function relationships(rels: readonly Rel[]): string {
  return `${XML_DECL}<Relationships xmlns="${PKG_REL}">${rels
    .map(
      (r) =>
        `<Relationship Id="${r.id}" Type="${r.type.includes(":") ? r.type : `${R}/${r.type}`}" Target="${xmlEscape(r.target)}"${r.external ? ` TargetMode="External"` : ""}/>`,
    )
    .join("")}</Relationships>`;
}

const CLR_MAP = `bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"`;

const MASTER_XML = `${XML_DECL}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${groupProperties()}</p:spTree></p:cSld><p:clrMap ${CLR_MAP}/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst></p:sldMaster>`;

const LAYOUT_XML = `${XML_DECL}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${groupProperties()}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;

function themeXml(): string {
  const clr = (tag: string, hex: string) =>
    `<a:${tag}><a:srgbClr val="${hex}"/></a:${tag}>`;
  const font = (tag: string) =>
    `<a:${tag}><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:${tag}>`;
  const three = (tag: string, inner: string) =>
    `<a:${tag}>${inner.repeat(3)}</a:${tag}>`;
  const fill = `<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>`;
  return `${XML_DECL}<a:theme xmlns:a="${A}" name="pdf.xyz"><a:themeElements><a:clrScheme name="pdf.xyz">${clr("dk1", "000000")}${clr("lt1", "FFFFFF")}${clr("dk2", "1F2937")}${clr("lt2", "F3F4F6")}${clr("accent1", "4F81BD")}${clr("accent2", "C0504D")}${clr("accent3", "9BBB59")}${clr("accent4", "8064A2")}${clr("accent5", "4BACC6")}${clr("accent6", "F79646")}${clr("hlink", "0563C1")}${clr("folHlink", "954F72")}</a:clrScheme><a:fontScheme name="pdf.xyz">${font("majorFont")}${font("minorFont")}</a:fontScheme><a:fmtScheme name="pdf.xyz">${three("fillStyleLst", fill)}${three("lnStyleLst", `<a:ln w="9525">${fill}</a:ln>`)}${three("effectStyleLst", "<a:effectStyle><a:effectLst/></a:effectStyle>")}${three("bgFillStyleLst", fill)}</a:fmtScheme></a:themeElements></a:theme>`;
}

const CORE_PART = "docProps/core.xml";
const CORE_REL =
  "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties";
const CORE_CT = "application/vnd.openxmlformats-package.core-properties+xml";

/** The core properties part, or null when there is nothing to say. */
function coreXml(p: PptxProperties | undefined): string | null {
  const fields = [
    ["dc:title", p?.title],
    ["dc:subject", p?.subject],
    ["dc:creator", p?.author],
    ["cp:keywords", p?.keywords],
  ].flatMap(([tag, value]) =>
    value ? [`<${tag}>${xmlEscape(value)}</${tag}>`] : [],
  );
  return fields.length === 0
    ? null
    : `${XML_DECL}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/">${fields.join("")}</cp:coreProperties>`;
}

/** A PPTX PowerPoint opens: one slide per entry of `deck.slides`, in order. */
export async function pptxPackage(deck: PptxDeck): Promise<Uint8Array> {
  const zip = new JSZip();
  const slides = deck.slides;
  const n = slides.length;
  const slideNumbers = slides.map((_, i) => i + 1);
  // Slides take rId1…rIdN; the master and theme the two ids after them.
  const masterRel = `rId${n + 1}`;
  const themeRel = `rId${n + 2}`;

  // Media parts, one per distinct key, named by first use.
  const mediaName = new Map<string, string>();
  const usedExts = new Set<MediaExt>();
  for (const slide of slides)
    for (const shape of slide.shapes) {
      if (shape.kind !== "picture" || mediaName.has(shape.media.key)) continue;
      const name = `image${mediaName.size + 1}.${shape.media.ext}`;
      mediaName.set(shape.media.key, name);
      usedExts.add(shape.media.ext);
      // Already compressed (JPEG, PNG): stored, not deflated a second time.
      zip.file(`ppt/media/${name}`, shape.media.bytes, {
        compression: "STORE",
      });
    }

  const core = coreXml(deck.properties);
  if (core) zip.file(CORE_PART, core);

  const override = (part: string, type: string) =>
    `<Override PartName="/${part}" ContentType="${type}"/>`;
  zip.file(
    "[Content_Types].xml",
    `${XML_DECL}<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[
      ...usedExts,
    ]
      .sort()
      .map(
        (ext) =>
          `<Default Extension="${ext}" ContentType="${MEDIA_CONTENT_TYPES[ext]}"/>`,
      )
      .join(
        "",
      )}${override("ppt/presentation.xml", `${PML_CT}.presentation.main+xml`)}${override("ppt/slideMasters/slideMaster1.xml", `${PML_CT}.slideMaster+xml`)}${override("ppt/slideLayouts/slideLayout1.xml", `${PML_CT}.slideLayout+xml`)}${override("ppt/theme/theme1.xml", "application/vnd.openxmlformats-officedocument.theme+xml")}${slideNumbers
      .map((k) => override(`ppt/slides/slide${k}.xml`, `${PML_CT}.slide+xml`))
      .join("")}${core ? override(CORE_PART, CORE_CT) : ""}</Types>`,
  );
  zip.file(
    "_rels/.rels",
    relationships([
      { id: "rId1", type: "officeDocument", target: "ppt/presentation.xml" },
      ...(core ? [{ id: "rId2", type: CORE_REL, target: CORE_PART }] : []),
    ]),
  );
  const clamp = (v: number) =>
    Math.min(SLIDE_SIZE_MAX_EMU, Math.max(SLIDE_SIZE_MIN_EMU, int(v)));
  zip.file(
    "ppt/presentation.xml",
    `${XML_DECL}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="${masterRel}"/></p:sldMasterIdLst><p:sldIdLst>${slideNumbers
      .map((k) => `<p:sldId id="${255 + k}" r:id="rId${k}"/>`)
      .join(
        "",
      )}</p:sldIdLst><p:sldSz cx="${clamp(deck.width)}" cy="${clamp(deck.height)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
  );
  zip.file(
    "ppt/_rels/presentation.xml.rels",
    relationships([
      ...slideNumbers.map((k) => ({
        id: `rId${k}`,
        type: "slide",
        target: `slides/slide${k}.xml`,
      })),
      {
        id: masterRel,
        type: "slideMaster",
        target: "slideMasters/slideMaster1.xml",
      },
      { id: themeRel, type: "theme", target: "theme/theme1.xml" },
    ]),
  );
  zip.file("ppt/slideMasters/slideMaster1.xml", MASTER_XML);
  zip.file(
    "ppt/slideMasters/_rels/slideMaster1.xml.rels",
    relationships([
      {
        id: "rId1",
        type: "slideLayout",
        target: "../slideLayouts/slideLayout1.xml",
      },
      { id: "rId2", type: "theme", target: "../theme/theme1.xml" },
    ]),
  );
  zip.file("ppt/slideLayouts/slideLayout1.xml", LAYOUT_XML);
  zip.file(
    "ppt/slideLayouts/_rels/slideLayout1.xml.rels",
    relationships([
      {
        id: "rId1",
        type: "slideMaster",
        target: "../slideMasters/slideMaster1.xml",
      },
    ]),
  );
  zip.file("ppt/theme/theme1.xml", themeXml());
  slides.forEach((slide, i) => {
    const k = i + 1;
    // rId1 is the layout; each distinct picture or address takes the next.
    const rels: Rel[] = [
      {
        id: "rId1",
        type: "slideLayout",
        target: "../slideLayouts/slideLayout1.xml",
      },
    ];
    const relFor = new Map<string, string>();
    const linkFor = new Map<string, string>();
    const link: LinkRel = (href) => {
      let rel = linkFor.get(href);
      if (!rel) {
        rel = `rId${rels.length + 1}`;
        linkFor.set(href, rel);
        rels.push({ id: rel, type: "hyperlink", target: href, external: true });
      }
      return rel;
    };
    let id = 1;
    const shapes = slide.shapes
      .map((shape) => {
        id += 1;
        if (shape.kind === "text") return textBoxXml(shape, id, link);
        if (shape.kind === "link") return linkAreaXml(shape, id, link);
        if (shape.kind === "drawing") return drawingXml(shape, id);
        let rel = relFor.get(shape.media.key);
        if (!rel) {
          rel = `rId${rels.length + 1}`;
          relFor.set(shape.media.key, rel);
          rels.push({
            id: rel,
            type: "image",
            target: `../media/${mediaName.get(shape.media.key)!}`,
          });
        }
        return pictureXml(shape, id, rel);
      })
      .join("");
    zip.file(
      `ppt/slides/slide${k}.xml`,
      `${XML_DECL}<p:sld ${NS}><p:cSld name="${xmlEscape(slide.name)}">${backgroundXml(slide.background)}<p:spTree>${groupProperties()}${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
    );
    zip.file(`ppt/slides/_rels/slide${k}.xml.rels`, relationships(rels));
  });
  return new Uint8Array(
    await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }),
  );
}
