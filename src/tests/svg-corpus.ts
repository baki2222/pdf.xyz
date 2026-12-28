/**
 * SVG files as people have them, for SVG to PDF: each one is written here in
 * the style of the program named (`excel-chart` is one Excel really saved),
 * with the page size its PDF must have and the words that must stay text.
 *
 * Read by the real-Chromium test, which draws each PDF and compares it with
 * Chromium's own picture of the SVG, and by the in-image proof.
 */
import { solidPng } from "./epub-fixtures";

import type { SvgSample } from "@/lib/workers/svg-to-pdf/image-proof";

const NS = 'xmlns="http://www.w3.org/2000/svg"';
const XLINK = 'xmlns:xlink="http://www.w3.org/1999/xlink"';
const mm = (n: number) => (n / 25.4) * 72;
const px = (n: number) => n * 0.75;

const b64 = (bytes: Uint8Array | string) =>
  Buffer.from(bytes as Uint8Array).toString("base64");

/** Four colours in quarters, so a picture turned or flipped shows. */
export function quartersSvg(): string {
  return `<svg ${NS} width="40" height="40"><path fill="#d22" d="M0 0h20v20H0z"/><path fill="#2a2" d="M20 0h20v20H20z"/><path fill="#22d" d="M0 20h20v20H0z"/><path fill="#fb0" d="M20 20h20v20H20z"/></svg>`;
}

/** A 100 mm ruler line with its ends, in a drawing 120 x 40 mm. */
export const RULER_MM = `<svg ${NS} width="120mm" height="40mm" viewBox="0 0 120 40"><path d="M10 20H110" stroke="#000" stroke-width=".25" fill="none"/><path d="M10 15v10M110 15v10" stroke="#000" stroke-width=".25" fill="none"/></svg>`;

const pngUri = (rgb: readonly number[], size = 24) =>
  `data:image/png;base64,${b64(solidPng(size, rgb))}`;

function utf16(text: string, order: "le" | "be"): Uint8Array {
  const le = Buffer.from(`\uFEFF${text}`, "utf16le");
  return new Uint8Array(order === "le" ? le : le.swap16());
}

const LIGHT_GRID = Array.from(
  { length: 60 },
  (_, i) =>
    `<circle cx="${10 + (i % 10) * 20}" cy="${10 + Math.floor(i / 10) * 20}" r="${3 + (i % 5)}" fill="hsl(${i * 6} 70% 50%)"/>`,
).join("");

const EXCEL_CHART = `<svg width="722" height="434" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" xml:space="preserve" overflow="hidden"><defs><clipPath id="clip0"><rect x="19" y="19" width="722" height="434"/></clipPath></defs><g clip-path="url(#clip0)" transform="translate(-19 -19)"><rect x="20" y="20" width="720" height="432" fill="#FFFFFF"/><g><rect x="72" y="101" width="552" height="304" fill="#FFFFFF"/></g><g><path d="M72 344 624 344M72 283 624 283M72 223 624 223M72 162 624 162M72 101 624 101" stroke="#898989" stroke-width="2" stroke-linejoin="round" stroke-miterlimit="10" fill="none"/></g><g><path d="M114 259 169 259 169 405 114 405ZM252 174 307 174 307 405 252 405ZM390 320 445 320 445 405 390 405ZM527 126 583 126 583 405 527 405Z" fill="#156082"/></g><g><path d="M0 0 0.00015748 304" stroke="#898989" stroke-width="2" stroke-linejoin="round" stroke-miterlimit="10" fill="none" fill-rule="evenodd" transform="matrix(1 0 0 -1 72 405)"/></g><g><path d="M72 405 624 405" stroke="#898989" stroke-width="2" stroke-linejoin="round" stroke-miterlimit="10" fill="none" fill-rule="evenodd"/></g><g><text font-family="Arial,Arial_MSFontService,sans-serif" font-weight="400" font-size="20" transform="translate(33 168)">20</text></g><g><text font-family="Arial,Arial_MSFontService,sans-serif" font-weight="400" font-size="20" transform="translate(125.258 435)">Jan</text></g><g><text font-family="Arial,Arial_MSFontService,sans-serif" font-weight="400" font-size="20" transform="translate(262.002 435)">Feb</text></g><g><text font-family="Arial,Arial_MSFontService,sans-serif" font-weight="700" font-size="36" transform="translate(332.965 69)">Sales</text></g><rect x="20" y="20" width="720" height="432" stroke="#898989" stroke-width="2" stroke-linejoin="round" stroke-miterlimit="10" fill="none"/></g></svg>`;

export const SVG_CORPUS: SvgSample[] = [
  { name: "ruler-mm", svg: RULER_MM, pt: [mm(120), mm(40)] },
  {
    name: "ruler-in",
    svg: `<svg ${NS} width="5in" height="2in" viewBox="0 0 127 50.8"><path d="M10 20H110" stroke="#000" stroke-width=".5"/></svg>`,
    pt: [360, 144],
  },
  {
    name: "ruler-cm-no-viewbox",
    svg: `<svg ${NS} width="12cm" height="4cm"><path d="M37.795 60H415.748" stroke="#000" stroke-width="2"/></svg>`,
    pt: [mm(120), mm(40)],
  },
  {
    name: "ruler-pt-pc",
    svg: `<svg ${NS} width="300pt" height="10pc" viewBox="0 0 300 120"><path d="M8.27 60H291.73" stroke="#000"/></svg>`,
    pt: [300, 120],
  },
  {
    name: "odd-px",
    svg: `<svg ${NS} width="333.333" height="211.7px"><rect width="333.333" height="211.7" fill="#e8f0ff"/><path d="M5 5L328 206" stroke="#235" stroke-width="3"/></svg>`,
    pt: [px(333.333), px(211.7)],
  },
  {
    name: "viewbox-only",
    svg: `<svg ${NS} viewBox="0 0 640 400"><rect x="20" y="20" width="600" height="360" rx="24" fill="#0a7"/></svg>`,
    pt: [480, 300],
  },
  {
    name: "viewbox-offset",
    svg: `<svg ${NS} viewBox="-50 -50 100 100"><circle r="45" fill="none" stroke="#c03" stroke-width="6"/></svg>`,
    pt: [75, 75],
  },
  {
    name: "percent-size",
    svg: `<svg ${NS} width="100%" height="100%" viewBox="0 0 300 150"><path d="M0 150L150 0l150 150z" fill="#58c"/></svg>`,
    pt: [225, 112.5],
  },
  {
    name: "width-only",
    svg: `<svg ${NS} width="200" viewBox="0 0 100 50"><ellipse cx="50" cy="25" rx="48" ry="23" fill="#fa3"/></svg>`,
    pt: [150, 75],
  },
  {
    name: "no-size-at-all",
    svg: `<svg ${NS}><rect x="10" y="10" width="280" height="130" fill="#937"/></svg>`,
    pt: [225, 112.5],
  },
  {
    name: "no-xmlns",
    svg: `<svg width="200" height="100" viewBox="0 0 200 100"><rect width="200" height="100" fill="#ddd"/><text x="20" y="60" font-size="24">Handmade</text></svg>`,
    pt: [150, 75],
    words: ["Handmade"],
  },
  {
    name: "inkscape",
    svg: `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<!-- Created with Inkscape (http://www.inkscape.org/) -->
<svg width="210mm" height="100mm" viewBox="0 0 210 100" version="1.1" id="svg5" inkscape:version="1.3" sodipodi:docname="label.svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" xmlns:sodipodi="http://sodipodi.sourceforge.net/DTD/sodipodi-0.dtd" ${NS} xmlns:svg="http://www.w3.org/2000/svg"><sodipodi:namedview id="namedview7" pagecolor="#ffffff" inkscape:zoom="0.9"/><defs id="defs2"/><g inkscape:label="Layer 1" inkscape:groupmode="layer" id="layer1"><path style="fill:#ffcc00;stroke:#000000;stroke-width:0.5;stroke-linecap:round" d="M 20,80 C 40,10 90,10 110,80 Z" id="path1" sodipodi:nodetypes="ccc"/><text xml:space="preserve" style="font-size:10.5833px;line-height:1.25;font-family:sans-serif;stroke-width:0.264583" x="120" y="50" id="text1"><tspan sodipodi:role="line" id="tspan1" x="120" y="50">Garden label</tspan></text></g></svg>`,
    pt: [mm(210), mm(100)],
    words: ["Garden label"],
  },
  {
    name: "illustrator",
    svg: `<?xml version="1.0" encoding="utf-8"?>
<!-- Generator: Adobe Illustrator 24.0.0, SVG Export Plug-In . SVG Version: 6.00 Build 0)  -->
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [
	<!ENTITY ns_extend "http://ns.adobe.com/Extensibility/1.0/">
	<!ENTITY ns_ai "http://ns.adobe.com/AdobeIllustrator/10.0/">
	<!ENTITY ns_svg "http://www.w3.org/2000/svg">
	<!ENTITY ns_xlink "http://www.w3.org/1999/xlink">
]>
<svg version="1.1" id="Layer_1" xmlns:x="&ns_extend;" xmlns:i="&ns_ai;" xmlns="&ns_svg;" xmlns:xlink="&ns_xlink;" x="0px" y="0px" viewBox="0 0 200 200" style="enable-background:new 0 0 200 200;" xml:space="preserve">
<style type="text/css">.st0{fill:#E94E1B;}.st1{fill:none;stroke:#1D1D1B;stroke-width:4;stroke-miterlimit:10;}</style>
<switch><foreignObject requiredExtensions="&ns_ai;" x="0" y="0" width="1" height="1"><i:aipgfRef xlink:href="#adobe_illustrator_pgf"/></foreignObject>
<g i:extraneous="self"><circle class="st0" cx="100" cy="100" r="70"/><path class="st1" d="M30,100h140M100,30v140"/></g></switch>
<i:aipgf id="adobe_illustrator_pgf" i:pgfEncoding="zstd/base64" i:pgfVersion="24">KLUv/QBYlJ4B+n8KDTHwbQOAQDTgCAIBAgEA</i:aipgf></svg>`,
    pt: [150, 150],
  },
  {
    name: "figma",
    svg: `<svg width="320" height="180" viewBox="0 0 320 180" fill="none" ${NS}><g clip-path="url(#clip0_1_2)"><rect width="320" height="180" fill="white"/><rect x="24" y="24" width="272" height="132" rx="16" fill="url(#paint0_linear_1_2)"/><path fill-rule="evenodd" clip-rule="evenodd" d="M160 50L190 110H130L160 50Z" fill="white" fill-opacity="0.8"/></g><defs><linearGradient id="paint0_linear_1_2" x1="24" y1="24" x2="296" y2="156" gradientUnits="userSpaceOnUse"><stop stop-color="#7B61FF"/><stop offset="1" stop-color="#18A0FB"/></linearGradient><clipPath id="clip0_1_2"><rect width="320" height="180" fill="white"/></clipPath></defs></svg>`,
    pt: [240, 135],
  },
  {
    name: "figma-drop-shadow",
    svg: `<svg width="200" height="140" viewBox="0 0 200 140" fill="none" ${NS}><rect width="200" height="140" fill="#F5F5F5"/><g filter="url(#filter0_d)"><rect x="40" y="30" width="120" height="70" rx="10" fill="white"/></g><defs><filter id="filter0_d" x="20" y="14" width="160" height="110" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="hardAlpha"/><feOffset dy="4"/><feGaussianBlur stdDeviation="10"/><feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.35 0"/><feBlend mode="normal" in2="BackgroundImageFix" result="effect1_dropShadow"/><feBlend mode="normal" in="SourceGraphic" in2="effect1_dropShadow" result="shape"/></filter></defs></svg>`,
    pt: [150, 105],
  },
  {
    name: "canva",
    svg: `<svg ${NS} ${XLINK} width="500" zoomAndPan="magnify" viewBox="0 0 375 374.999991" height="500" preserveAspectRatio="xMidYMid meet" version="1.0"><defs><clipPath id="4b2f"><path d="M 37.5 37.5 L 337.5 37.5 L 337.5 337.5 L 37.5 337.5 Z M 37.5 37.5 " clip-rule="nonzero"/></clipPath></defs><rect x="-37.5" width="450" fill="#ffffff" y="-37.499999" height="449.999989" fill-opacity="1"/><g clip-path="url(#4b2f)"><path fill="#ff5757" d="M 187.5 10 L 365 187.5 L 187.5 365 L 10 187.5 Z M 187.5 10 " fill-opacity="1" fill-rule="nonzero"/></g></svg>`,
    pt: [375, 375],
  },
  {
    name: "drawio-foreign-object",
    svg: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
<svg ${NS} ${XLINK} version="1.1" width="241px" height="121px" viewBox="-0.5 -0.5 241 121" style="background: transparent; color-scheme: light dark;"><defs/><g><rect x="0" y="0" width="240" height="120" rx="18" ry="18" fill="#dae8fc" stroke="#6c8ebf" style="fill: light-dark(rgb(218, 232, 252), rgb(29, 41, 59)); stroke: light-dark(rgb(108, 142, 191), rgb(92, 121, 163));" pointer-events="all"/><g transform="translate(-0.5 -0.5)"><switch><foreignObject pointer-events="none" width="100%" height="100%" requiredFeatures="http://www.w3.org/TR/SVG11/feature#Extensibility" style="overflow: visible; text-align: left;"><div xmlns="http://www.w3.org/1999/xhtml" style="display: flex; align-items: unsafe center; justify-content: unsafe center; width: 238px; height: 1px; padding-top: 60px; margin-left: 1px;"><div style="box-sizing: border-box; font-size: 0px; text-align: center; "><div style="display: inline-block; font-size: 12px; font-family: Helvetica; color: light-dark(#000000, #ffffff); line-height: 1.2; white-space: normal;">Start the <b>pump</b></div></div></div></foreignObject><text x="120" y="64" fill="#000" font-size="12px" text-anchor="middle">Start the pump</text></switch></g></g></svg>`,
    pt: [px(241), px(121)],
    words: ["Start the", "pump"],
  },
  {
    name: "mermaid",
    svg: `<svg id="mermaid-1" width="100%" ${NS} class="flowchart" style="max-width: 224px;" viewBox="0 0 224 134" role="graphics-document document"><style>#mermaid-1{font-family:"trebuchet ms",verdana,arial,sans-serif;font-size:16px;fill:#333;}#mermaid-1 .node rect{fill:#ECECFF;stroke:#9370DB;stroke-width:1px;}#mermaid-1 .label{color:#333;}#mermaid-1 .edge{stroke:#333;fill:none;stroke-width:2px}</style><defs><marker id="arrow" viewBox="0 0 10 10" refX="5" refY="5" markerUnits="userSpaceOnUse" markerWidth="8" markerHeight="8" orient="auto"><path d="M 0 0 L 10 5 L 0 10 z" style="fill:#333"/></marker></defs><g class="node"><rect x="8" y="8" width="90" height="54"/><g class="label" transform="translate(28, 23)"><foreignObject width="60" height="24"><div xmlns="http://www.w3.org/1999/xhtml" style="display: table-cell; white-space: nowrap; line-height: 1.5; max-width: 200px;"><span class="nodeLabel"><p style="margin:0">Order</p></span></div></foreignObject></g></g><path class="edge" d="M98 35L160 100" marker-end="url(#arrow)"/><rect x="160" y="90" width="50" height="30" fill="#ECECFF" stroke="#9370DB"/></svg>`,
    // max-width says 224 px, which is also the viewBox.
    pt: [168, 100.5],
    words: ["Order"],
  },
  {
    name: "matplotlib",
    svg: `<?xml version="1.0" encoding="utf-8" standalone="no"?>
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
<svg ${XLINK} width="288pt" height="216pt" viewBox="0 0 288 216" ${NS} version="1.1"><metadata><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></metadata><defs><style type="text/css">*{stroke-linejoin: round; stroke-linecap: butt}</style></defs><g id="figure_1"><g id="patch_1"><path d="M 0 216 L 288 216 L 288 0 L 0 0 z" style="fill: #ffffff"/></g><g id="line2d_1"><path d="M 40 180 L 90 60 L 140 130 L 190 40 L 250 90" clip-path="url(#p1)" style="fill: none; stroke: #1f77b4; stroke-width: 1.5; stroke-linecap: square"/></g><g id="xtick_1"><defs><path id="mb1" d="M 0 0 L 0 3.5" style="stroke: #000000; stroke-width: 0.8"/></defs><g><use xlink:href="#mb1" x="40" y="190" style="stroke: #000000; stroke-width: 0.8"/><use xlink:href="#mb1" x="140" y="190" style="stroke: #000000"/></g><g transform="translate(36.8 206) scale(0.1 -0.1)"><defs><path id="DejaVuSans-31" d="M 794 531 L 1825 531 L 1825 4091 L 703 3866 L 703 4441 L 1819 4666 L 2450 4666 L 2450 531 L 3481 531 L 3481 0 L 794 0 L 794 531 z" transform="scale(0.015625)"/></defs><use xlink:href="#DejaVuSans-31"/></g></g></g><defs><clipPath id="p1"><rect x="36" y="25" width="220" height="165"/></clipPath></defs></svg>`,
    pt: [288, 216],
  },
  {
    name: "excel-chart",
    svg: EXCEL_CHART,
    pt: [px(722), px(434)],
    words: ["Sales", "Jan", "Feb"],
  },
  {
    name: "libreoffice-draw",
    svg: `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
<svg width="100mm" height="60mm" viewBox="0 0 10000 6000" version="1.1" baseProfile="tiny" ${NS} stroke-width="28.222" stroke-linejoin="round" xml:space="preserve"><g visibility="visible" id="MasterSlide_1_Default"><desc>Master slide</desc></g><g class="Page"><g class="com.sun.star.drawing.CustomShape"><g><path fill="rgb(114,159,207)" stroke="none" d="M 5000,4500 L 1000,4500 1000,1000 9000,1000 9000,4500 5000,4500 Z"/><path fill="none" stroke="rgb(52,101,164)" d="M 5000,4500 L 1000,4500 1000,1000 9000,1000 9000,4500 5000,4500 Z"/><text class="TextShape"><tspan class="TextParagraph" font-family="Liberation Sans, sans-serif" font-size="635px" font-weight="400"><tspan class="TextPosition" x="3200" y="3000"><tspan fill="rgb(0,0,0)" stroke="none">Delivery note</tspan></tspan></tspan></text></g></g></g></svg>`,
    pt: [mm(100), mm(60)],
    words: ["Delivery note"],
  },
  {
    name: "laser-hairlines",
    svg: `<svg ${NS} width="300mm" height="200mm" viewBox="0 0 300 200"><g fill="none" stroke="#ff0000" stroke-width="0.001"><rect x="5" y="5" width="290" height="190"/><circle cx="150" cy="100" r="60"/><path d="M20 20L280 180"/></g></svg>`,
    pt: [mm(300), mm(200)],
  },
  {
    name: "sewing-pattern",
    svg: `<svg ${NS} width="841mm" height="1189mm" viewBox="0 0 841 1189"><path d="M100 100C300 50 500 200 700 1000L150 1100Z" fill="none" stroke="#000" stroke-width="1" stroke-dasharray="10 4"/><text x="200" y="600" font-size="30">Front piece</text></svg>`,
    pt: [mm(841), mm(1189)],
    words: ["Front piece"],
  },
  {
    name: "icon-current-color",
    svg: `<svg ${NS} width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-6.219-8.56"/><path d="M12 7v5l3 3"/></svg>`,
    pt: [18, 18],
  },
  {
    name: "icon-tiny",
    svg: `<svg ${NS} width="4mm" height="4mm" viewBox="0 0 16 16"><path d="M1 8l5 5L15 3" fill="none" stroke="#080" stroke-width="2"/></svg>`,
    pt: [mm(4), mm(4)],
  },
  {
    name: "utf16-le",
    svg: utf16(
      `<?xml version="1.0" encoding="UTF-16"?><svg ${NS} width="200" height="80"><rect width="200" height="80" fill="#eef"/><text x="10" y="50" font-size="24">Größe été</text></svg>`,
      "le",
    ),
    pt: [150, 60],
    words: ["Größe été"],
  },
  {
    name: "utf16-be",
    svg: utf16(
      `<?xml version="1.0" encoding="UTF-16"?><svg ${NS} width="200" height="80"><rect width="200" height="80" fill="#fee"/><text x="10" y="50" font-size="24">Big end</text></svg>`,
      "be",
    ),
    pt: [150, 60],
    words: ["Big end"],
  },
  {
    name: "utf8-bom",
    svg: `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\n<svg ${NS} width="160" height="60"><rect width="160" height="60" fill="#efe"/><text x="10" y="40" font-size="20">Señal</text></svg>`,
    pt: [120, 45],
    words: ["Señal"],
  },
  {
    name: "latin1",
    svg: new Uint8Array(
      Buffer.from(
        `<?xml version="1.0" encoding="ISO-8859-1"?><svg ${NS} width="160" height="60"><rect width="160" height="60" fill="#eee"/><text x="10" y="40" font-size="20">Café</text></svg>`,
        "latin1",
      ),
    ),
    pt: [120, 45],
    words: ["Café"],
  },
  {
    name: "radial-gradient",
    svg: `<svg ${NS} width="200" height="200"><defs><radialGradient id="g" cx=".35" cy=".35" r=".7"><stop offset="0" stop-color="#fff"/><stop offset=".5" stop-color="#4af"/><stop offset="1" stop-color="#024"/></radialGradient></defs><circle cx="100" cy="100" r="90" fill="url(#g)"/></svg>`,
    pt: [150, 150],
  },
  {
    name: "pattern",
    svg: `<svg ${NS} width="200" height="120"><defs><pattern id="p" width="20" height="20" patternUnits="userSpaceOnUse"><rect width="20" height="20" fill="#fff"/><path d="M0 20L20 0" stroke="#c40" stroke-width="3"/></pattern></defs><rect width="200" height="120" fill="url(#p)"/></svg>`,
    pt: [150, 90],
  },
  {
    // An A4 floor plan's hatching beside a gradient, turned and moved.
    name: "pattern-and-gradient",
    svg: `<svg ${NS} width="210mm" height="297mm" viewBox="0 0 210 297"><defs><pattern id="h" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(30)"><path d="M0 0V4" stroke="#036" stroke-width=".8"/></pattern><linearGradient id="g" x2="1"><stop stop-color="#c40"/><stop offset="1" stop-color="#ff8"/></linearGradient></defs><rect x="10" y="10" width="190" height="130" fill="url(#h)"/><rect x="40" y="160" width="130" height="90" fill="url(#g)"/></svg>`,
    pt: [mm(210), mm(297)],
  },
  {
    name: "mask",
    svg: `<svg ${NS} width="200" height="120"><defs><linearGradient id="f"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient><mask id="m"><rect width="200" height="120" fill="url(#f)"/></mask></defs><rect width="200" height="120" fill="#ff8"/><rect width="200" height="120" fill="#036" mask="url(#m)"/></svg>`,
    pt: [150, 90],
  },
  {
    name: "blend-modes",
    svg: `<svg ${NS} width="200" height="120"><g style="isolation:isolate"><circle cx="70" cy="60" r="50" fill="#0cf"/><circle cx="110" cy="60" r="50" fill="#f0c" style="mix-blend-mode:multiply"/><circle cx="140" cy="60" r="40" fill="#fe0" style="mix-blend-mode:multiply"/></g></svg>`,
    pt: [150, 90],
  },
  {
    name: "opacity",
    svg: `<svg ${NS} width="200" height="120"><g opacity=".5"><rect x="10" y="10" width="100" height="80" fill="#d00"/><rect x="60" y="30" width="120" height="80" fill="#00d"/></g></svg>`,
    pt: [150, 90],
  },
  {
    name: "blur",
    svg: `<svg ${NS} width="200" height="120"><filter id="b"><feGaussianBlur stdDeviation="4"/></filter><rect width="200" height="120" fill="#fff"/><circle cx="100" cy="60" r="36" fill="#d30" filter="url(#b)"/></svg>`,
    pt: [150, 90],
  },
  {
    name: "use-and-symbol",
    svg: `<svg ${NS} ${XLINK} width="200" height="100"><symbol id="s" viewBox="0 0 10 10"><path d="M5 0l5 10H0z"/></symbol><use href="#s" x="10" y="10" width="60" height="80" fill="#06c"/><use xlink:href="#s" x="100" y="20" width="80" height="60" fill="#c60"/></svg>`,
    pt: [150, 75],
  },
  {
    name: "markers",
    svg: `<svg ${NS} width="200" height="100"><defs><marker id="a" orient="auto" markerWidth="6" markerHeight="6" refX="3" refY="3"><path d="M0 0l6 3-6 3z" fill="#a00"/></marker></defs><polyline points="20,80 80,20 140,70 180,30" fill="none" stroke="#333" stroke-width="3" marker-mid="url(#a)" marker-end="url(#a)"/></svg>`,
    pt: [150, 75],
  },
  {
    name: "text-path",
    svg: `<svg ${NS} width="300" height="160"><path id="c" d="M20 130C80 20 220 20 280 130" fill="none" stroke="#ccc"/><text font-size="22" fill="#222"><textPath href="#c">Around the bend</textPath></text></svg>`,
    pt: [225, 120],
    words: ["Around"],
  },
  {
    name: "arabic",
    svg: `<svg ${NS} width="300" height="80"><rect width="300" height="80" fill="#fff"/><text x="280" y="50" font-size="30" direction="rtl">مرحبا بالعالم</text></svg>`,
    pt: [225, 60],
  },
  {
    name: "bengali",
    svg: `<svg ${NS} width="300" height="80"><rect width="300" height="80" fill="#fff"/><text x="20" y="50" font-size="30">আমার বাংলা</text></svg>`,
    pt: [225, 60],
  },
  {
    name: "embedded-png",
    svg: `<svg ${NS} ${XLINK} width="200" height="120"><rect width="200" height="120" fill="#eee"/><image x="20" y="20" width="80" height="80" xlink:href="${pngUri([200, 30, 90], 400)}"/><image x="110" y="20" width="80" height="80" href="data:image/svg+xml;base64,${b64(quartersSvg())}"/></svg>`,
    pt: [150, 90],
  },
  {
    name: "print-media-style",
    svg: `<svg ${NS} width="200" height="100"><style>@media screen{.a{fill:#0a0}}@media print{.a{fill:#a00}}@media (prefers-color-scheme:dark){.a{fill:#000}}</style><rect class="a" fill="#888" width="200" height="100"/></svg>`,
    pt: [150, 75],
  },
  {
    name: "many-circles",
    svg: `<svg ${NS} width="210" height="130">${LIGHT_GRID}</svg>`,
    pt: [px(210), px(130)],
  },
  {
    name: "root-style-size",
    svg: `<svg ${NS} style="width:60mm;height:30mm;background:#ffeecc" viewBox="0 0 60 30"><path d="M5 15h50" stroke="#000"/></svg>`,
    pt: [mm(60), mm(30)],
  },
  {
    name: "preserve-aspect-none",
    svg: `<svg ${NS} width="300" height="100" viewBox="0 0 100 100" preserveAspectRatio="none"><circle cx="50" cy="50" r="45" fill="#7a4"/></svg>`,
    pt: [225, 75],
  },
  {
    name: "root-overflow",
    svg: `<svg ${NS} width="100" height="100"><rect x="-50" y="40" width="300" height="20" fill="#249"/></svg>`,
    pt: [75, 75],
  },
  {
    name: "smil-animation",
    svg: `<svg ${NS} width="200" height="60"><rect x="10" y="10" width="40" height="40" fill="#940"><animate attributeName="x" from="10" to="150" dur="4s" repeatCount="indefinite"/></rect></svg>`,
    still: `<svg ${NS} width="200" height="60"><rect x="10" y="10" width="40" height="40" fill="#940"/></svg>`,
    pt: [150, 45],
  },
  {
    // One that has started, one a quarter of the way in at the start, and one
    // that waits: every shape of it moves by its own width in half a second.
    name: "css-animation",
    svg: `<svg ${NS} width="200" height="120"><style>@keyframes go{from{transform:none}to{transform:translateX(120px)}}.a{animation:go 1s linear infinite}.b{animation:go 1s linear -250ms infinite}.c{animation:go 1s linear 100ms infinite}</style><path class="a" d="M10 5h30v30h-30z" fill="#940"/><path class="b" d="M10 45h30v30h-30z" fill="#049"/><path class="c" d="M10 85h30v30h-30z" fill="#094"/></svg>`,
    still: `<svg ${NS} width="200" height="120"><path d="M10 5h30v30h-30z" fill="#940"/><path d="M40 45h30v30h-30z" fill="#049"/><path d="M10 85h30v30h-30z" fill="#094"/></svg>`,
    pt: [150, 90],
  },
  {
    // Every way to write a time: seconds with and without a unit, ms, min, a
    // clock, a list, another one's start or end, and a press that never comes.
    name: "animation-clocks",
    svg: `<svg ${NS} width="200" height="220"><rect x="10" y="5" width="20" height="20" fill="#940"><animate attributeName="x" from="10" to="170" begin="-250ms" dur="1s" repeatCount="indefinite"/></rect><rect x="90" y="30" width="20" height="20" fill="#049"><animate attributeName="x" values="10;170;10" dur="00:00:01" repeatDur="00:00.1"/></rect><rect x="10" y="55" width="20" height="20" fill="#094"><set id="for-1" attributeName="x" to="90" begin="0;5s" dur=".1"/></rect><rect x="10" y="80" width="20" height="20" fill="#609"><set attributeName="x" to="90" begin="for-1.begin + 0.1s"/></rect><rect x="10" y="105" width="20" height="20" fill="#069"><animateTransform attributeName="transform" type="translate" from="0" to="160" dur="0.0166min" fill="freeze"/></rect><rect x="10" y="130" width="20" height="20" fill="#660"><set attributeName="x" to="90" begin="click+0s; 00:00.1"/></rect><rect x="10" y="155" width="20" height="20" fill="#333"><set attributeName="x" to="90" end="100ms"/></rect><rect x="10" y="180" width="20" height="20" fill="#c06"><set attributeName="x" to="90" max="100ms"/></rect></svg>`,
    still: `<svg ${NS} width="200" height="220"><path d="M50 5h20v20h-20z" fill="#940"/><path d="M10 30h20v20h-20z" fill="#049"/><path d="M90 55h20v20h-20z" fill="#094"/><path d="M10 80h20v20h-20z" fill="#609"/><path d="M10 105h20v20h-20z" fill="#069"/><path d="M10 130h20v20h-20z" fill="#660"/><path d="M90 155h20v20h-20z" fill="#333"/><path d="M90 180h20v20h-20z" fill="#c06"/></svg>`,
    pt: [150, 165],
  },
  {
    name: "fallback-text-dx",
    svg: `<svg ${NS} width="260" height="60"><text x="10 40 70 100" y="40" font-size="26" fill="#111">WORDS apart</text></svg>`,
    pt: [195, 45],
    words: ["apart"],
  },
];

const again = (body: string, size = 'width="300" height="200"') =>
  `<svg ${NS} ${XLINK} ${size}>${body}</svg>`;
SVG_CORPUS.push(
  {
    // PowerPoint calls a plain gradient repeating; pdf.js drew it flat.
    name: "powerpoint-reflect",
    svg: again(
      '<defs><linearGradient x1="0" y1="100" x2="300" y2="100" gradientUnits="userSpaceOnUse" spreadMethod="reflect" id="f"><stop offset="0" stop-color="#F6C6AD"/><stop offset=".35" stop-color="#E97132"/><stop offset="1" stop-color="#84290A"/></linearGradient></defs><rect width="300" height="200" fill="url(#f)"/>',
    ),
    pt: [225, 150],
  },
  {
    // Taken from another gradient, turned, on a line, on letters, in a copy of a
    // shape that is not shown.
    name: "repeating-gradients",
    svg: again(
      '<defs><linearGradient id="b" spreadMethod="reflect" y2="60%" gradientTransform="rotate(30)"><stop offset="10%" stop-color="#05f"/><stop offset="80%" stop-color="#fa0"/></linearGradient><linearGradient id="g" xlink:href="#b" gradientUnits="userSpaceOnUse" x1="10%" x2="25%"/><radialGradient id="r" xlink:href="#b" r=".15" fx=".45" gradientTransform="scale(1 .6)"/><linearGradient id="t" x2=".2" spreadMethod="repeat"><stop stop-color="red"/><stop offset="1" stop-color="green" stop-opacity=".5"/></linearGradient><linearGradient id="u" gradientUnits="userSpaceOnUse" x1="0" x2="12" spreadMethod="repeat"><stop stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient><linearGradient id="v" xlink:href="#u"/></defs><rect width="150" height="200" fill="url(#g)"/><path d="M60 60V130" stroke="url(#u)" stroke-width="80"/><ellipse cx="225" cy="100" rx="70" ry="90" fill="url(#r)" stroke="url(#b)" stroke-width="9"/><g display="none"><rect id="s" width="60" height="40" fill="url(#v)"/></g><use href="#s" x="130" y="10"/><text x="20" y="190" font-size="40" fill="url(#t)" stroke="#fff" stroke-width=".5">Striped</text>',
    ),
    pt: [225, 150],
    words: ["Striped"],
  },
  {
    name: "svg-in-svg-with-pattern",
    svg: again(
      `<image width="200" height="200" href="data:image/svg+xml,${encodeURIComponent(`<svg ${NS} viewBox="0 0 50 50"><pattern id="p" width="5" height="5" patternUnits="userSpaceOnUse"><path d="M0 5L5 0" stroke="#c00"/></pattern><rect width="50" height="50" fill="url(#p)"/></svg>`)}"/>`,
    ),
    pt: [225, 150],
  },
  {
    name: "steady-lines",
    svg: again(
      '<rect x="50" y="50" width="900" height="500" fill="#ffd" stroke="#00a" stroke-width="4" vector-effect="non-scaling-stroke"/>',
      'width="100mm" height="60mm" viewBox="0 0 1000 600"',
    ),
    pt: [mm(100), mm(60)],
  },
);

export const svgBytes = (svg: string | Uint8Array): Uint8Array =>
  typeof svg === "string" ? new TextEncoder().encode(svg) : svg;

export { solidPng, NS as SVG_NS, XLINK as SVG_XLINK, pngUri };
