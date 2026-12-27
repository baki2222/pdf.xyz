/**
 * What runs INSIDE the browser, in worlds of our own on pages of our own: the
 * drawing's own scripts are off, its page may load nothing (`./render`), and
 * no parser for it exists on our side of the pipe.
 *
 * Text, not functions: a compiler's helpers do not exist over there.
 */
import { MAX_DRAWING_PARTS } from "./native-config";

/** What {@link INSPECT} answers. */
export type Inspection =
  | {
      ok: false;
      reason: "not_xml";
      line: number;
      column: number;
      detail: string;
    }
  | { ok: false; reason: "web_page" }
  | { ok: false; reason: "other_xml"; root: string }
  | { ok: false; reason: "no_size" }
  /** More than {@link MAX_DRAWING_PARTS}, counted before any of it is drawn. */
  | { ok: false; reason: "too_many_parts"; parts: number }
  | {
      ok: true;
      /** The drawing to print, when it is not the text that was sent. */
      text: string | null;
      /** Its own size, in CSS px. */
      width: number;
      height: number;
      /** Addresses it links to and does not hold, once each. */
      links: Record<
        "pictures" | "drawings" | "stylesheets" | "pages",
        string[]
      >;
      /** The fonts its text asks for; a probe for each is on the page. */
      fonts: string[];
      patterns: boolean;
      /** It holds a filter or a mask, which Chromium prints at 300 dots an inch. */
      effects: boolean;
      animated: boolean;
      scripted: boolean;
    };

/** The class of a font probe; two for each font, in the order of `fonts`. */
export const FONT_PROBE_CLASS = "pdfxyz-font-probe";
/** Fonts looked up for one drawing; more than that are not reported. */
export const MAX_FONTS_PROBED = 40;

/**
 * Reads the drawing with the browser's own XML parser: is it an SVG, how large
 * is it, what does it only link to, which fonts does its text ask for.
 *
 * It changes three things, and only when they are there:
 *   - a namespace left out is written in (`xmlns`, or a prefix's), which files
 *     cut out of a web page need;
 *   - a linked picture loses its link. It is never fetched, and Chromium would
 *     draw its broken-picture sign, which is not in the drawing;
 *   - a drawing that states no size and no viewBox gets both, as large as what
 *     it draws. 300 by 150 px, the browser's default, cuts larger ones.
 */
export const INSPECT = `function (text) {
  const SVG = "http://www.w3.org/2000/svg";
  const XLINK = "http://www.w3.org/1999/xlink";
  const doc0 = document;
  const body = doc0.body;
  const make = (name) => doc0.createElement(name);

  /** Where the root tag's name ends, past the prolog; -1 when there is none. */
  const afterRootName = (t) => {
    let i = 0;
    while (i < t.length) {
      while (i < t.length && t.charCodeAt(i) <= 32) i++;
      if (t.startsWith("<?", i)) {
        const e = t.indexOf("?>", i);
        if (e < 0) return -1;
        i = e + 2;
      } else if (t.startsWith("<!--", i)) {
        const e = t.indexOf("-->", i + 4);
        if (e < 0) return -1;
        i = e + 3;
      } else if (t.startsWith("<!", i)) {
        const subset = t.indexOf("[", i);
        let e = t.indexOf(">", i);
        if (e < 0) return -1;
        if (subset >= 0 && subset < e) {
          const close = t.indexOf("]", subset);
          if (close < 0) return -1;
          e = t.indexOf(">", close);
          if (e < 0) return -1;
        }
        i = e + 1;
      } else if (t[i] === "<") {
        i++;
        while (i < t.length && t.charCodeAt(i) > 32 && t[i] !== ">" && t[i] !== "/") i++;
        return i;
      } else return -1;
    }
    return -1;
  };
  const withDeclaration = (t, name, address) => {
    const at = afterRootName(t);
    return at < 0 ? t : t.slice(0, at) + " " + name + '="' + address + '"' + t.slice(at);
  };
  const parse = (t) => new DOMParser().parseFromString(t, "image/svg+xml");
  const errorOf = (d) => {
    const e = d.getElementsByTagName("parsererror")[0];
    return e ? e.textContent || "" : null;
  };

  let source = text;
  let changed = false;
  let doc = parse(source);
  let error = errorOf(doc);
  const known = { xlink: XLINK };
  for (let n = 0; error !== null && n < 20; n++) {
    const prefix = /Namespace prefix ([\\w.-]+)/.exec(error);
    if (!prefix) break;
    source = withDeclaration(
      source,
      "xmlns:" + prefix[1],
      known[prefix[1]] || "urn:pdfxyz:" + prefix[1],
    );
    changed = true;
    doc = parse(source);
    error = errorOf(doc);
  }
  const from = Math.max(0, afterRootName(source));
  const rootName = source.slice(source.lastIndexOf("<", from) + 1, from).toLowerCase();
  if (rootName === "html" || (error !== null && /^\\s*<!doctype\\s+html/i.test(source)))
    return { ok: false, reason: "web_page" };
  if (error !== null) {
    const at = /line (\\d+) at column (\\d+): ([^\\n]*)/.exec(error);
    return {
      ok: false,
      reason: "not_xml",
      line: at ? Number(at[1]) : 0,
      column: at ? Number(at[2]) : 0,
      detail: at ? at[3].slice(0, 160) : "",
    };
  }
  let root = doc.documentElement;
  if (root.localName === "svg" && !root.namespaceURI) {
    source = withDeclaration(source, "xmlns", SVG);
    changed = true;
    doc = parse(source);
    root = doc.documentElement;
  }
  if (root.localName !== "svg" || root.namespaceURI !== SVG)
    return { ok: false, reason: "other_xml", root: root.localName.slice(0, 40) };

  // How much the browser would hold to draw it: every element, those a <use>
  // copies counted for each copy. A letter with a place of its own and a sign
  // on a line's corner weigh like an element, a text about like five
  // (measured, see MAX_DRAWING_PARTS). Counted here, where nothing is copied
  // yet: a small crafted file can hold more copies than a computer has memory.
  const byId = new Map();
  for (const el of root.querySelectorAll("[id]"))
    if (!byId.has(el.id)) byId.set(el.id, el);
  const target = (el) => {
    if (el.localName !== "use" || el.namespaceURI !== SVG) return null;
    const address = (el.getAttribute("href") ?? el.getAttributeNS(XLINK, "href") ?? "").trim();
    if (address[0] !== "#") return null;
    let id = address.slice(1);
    if (!byId.has(id))
      try {
        id = decodeURIComponent(id);
      } catch {}
    return byId.get(id) || null;
  };
  const numbers = (value) => (value ? value.split(/[\\s,]+/).length : 0);
  const TEXT = new Set(["text", "tspan", "textPath"]);
  const weight = (el) => {
    if (!TEXT.has(el.localName)) return 1;
    let letters = 0;
    for (const child of el.childNodes)
      if (child.nodeType === 3 || child.nodeType === 4) letters += child.data.length;
    if (letters === 0) return 1;
    const placed = el.localName === "textPath"
      ? letters
      : Math.max(...["x", "y", "dx", "dy", "rotate"].map((name) => numbers(el.getAttribute(name))));
    return 5 + Math.min(letters, placed);
  };
  const signs = new Map();
  // Without a function that calls itself: a drawing can be nested very deep.
  const partsOf = (whole) => {
    const known = new Map();
    const open = [whole];
    while (open.length > 0) {
      const el = open[open.length - 1];
      const before = known.get(el);
      if (before !== undefined && before >= 0) {
        open.pop();
        continue;
      }
      const copied = target(el);
      if (before === undefined) {
        known.set(el, -1);
        for (let child = el.firstElementChild; child; child = child.nextElementSibling)
          if (!known.has(child)) open.push(child);
        if (copied && !known.has(copied)) open.push(copied);
        continue;
      }
      // Below zero: a copy of what it is in, which a browser does not draw.
      let sum = weight(el) + (signs.get(el) || 0);
      for (let child = el.firstElementChild; child; child = child.nextElementSibling)
        sum += Math.max(0, known.get(child));
      if (copied) sum += Math.max(0, known.get(copied));
      known.set(el, Math.min(sum, 1e15));
      open.pop();
    }
    return known;
  };
  const tooMany = (known) =>
    known.get(root) > ${MAX_DRAWING_PARTS}
      ? { ok: false, reason: "too_many_parts", parts: known.get(root) }
      : null;
  const parts = partsOf(root);
  const refused = tooMany(parts);
  if (refused) return refused;

  // What it links to.
  const links = { pictures: new Set(), drawings: new Set(), stylesheets: new Set(), pages: new Set() };
  const outside = (address) => {
    const a = (address || "").trim();
    return a !== "" && a[0] !== "#" && !/^data:/i.test(a);
  };
  const KIND = {
    image: "pictures", feimage: "pictures", img: "pictures", input: "pictures",
    source: "pictures", video: "pictures", use: "drawings", link: "stylesheets",
    iframe: "pages", object: "pages", embed: "pages",
  };
  for (const node of doc.childNodes)
    if (node.nodeType === 7 && node.target === "xml-stylesheet") {
      const at = /href\\s*=\\s*["']([^"']*)["']/.exec(node.data);
      if (at && outside(at[1])) links.stylesheets.add(at[1]);
    }
  let cut = false;
  for (const el of root.querySelectorAll("*")) {
    const kind = KIND[el.localName.toLowerCase()];
    if (!kind) continue;
    for (const [ns, name] of [[null, "href"], [XLINK, "href"], [null, "src"], [null, "data"], [null, "poster"]]) {
      const value = el.getAttributeNS(ns, name);
      if (value === null || !outside(value)) continue;
      links[kind].add(value.trim());
      if (kind === "pictures") {
        el.removeAttributeNS(ns, name);
        cut = true;
      }
    }
  }
  const scripted = root.getElementsByTagNameNS("*", "script").length > 0;

  // Its styles are worked out by the browser, on this page.
  const host = make("div");
  host.style.cssText = "display:none;font-family:serif";
  body.append(host);
  root = doc0.adoptNode(root);
  host.append(root);

  const provided = new Set();
  const cssName = (name) => name.trim().replace(/^["']|["']$/g, "");
  const readRules = (rules) => {
    for (const rule of rules) {
      const kind = rule.constructor.name;
      if (kind === "CSSImportRule") {
        if (outside(rule.href)) links.stylesheets.add(rule.href);
      } else if (kind === "CSSFontFaceRule") {
        if (/url\\(\\s*["']?data:/i.test(rule.style.getPropertyValue("src")))
          provided.add(cssName(rule.style.getPropertyValue("font-family")).toLowerCase());
      } else if (rule.cssRules && rule.cssRules.length) readRules(rule.cssRules);
    }
  };
  for (const style of root.querySelectorAll("style"))
    if (style.sheet) readRules(style.sheet.cssRules);

  // Its own size: absolute units as the browser computes them; percent and
  // nothing at all from the viewBox; one side from the other by its shape.
  const own = getComputedStyle(root);
  const side = (value) => (/px$/.test(value) ? parseFloat(value) : null);
  let width = side(own.width);
  let height = side(own.height);
  const box = root.viewBox && root.hasAttribute("viewBox") ? root.viewBox.baseVal : null;
  const boxed = box && box.width > 0 && box.height > 0;
  if (boxed) {
    if (width === null && height === null) {
      width = box.width;
      height = box.height;
    } else if (width === null) width = (height * box.width) / box.height;
    else if (height === null) height = (width * box.height) / box.width;
  } else if (width === null || height === null) {
    host.style.cssText = "position:absolute;left:0;top:0;visibility:hidden;font-family:serif";
    let drawn = { x: 0, y: 0, width: 0, height: 0 };
    try {
      drawn = root.getBBox();
    } catch {}
    host.style.cssText = "display:none;font-family:serif";
    if (width === null) width = Math.max(300, Math.ceil(drawn.x + drawn.width));
    if (height === null) height = Math.max(150, Math.ceil(drawn.y + drawn.height));
    if (Number.isFinite(width * height)) {
      root.setAttribute("viewBox", "0 0 " + width + " " + height);
      cut = true;
    }
  }
  if (!(width > 0 && height > 0 && Number.isFinite(width * height))) {
    host.remove();
    return { ok: false, reason: "no_size" };
  }

  // One walk for its fonts, its patterns and its CSS animations.
  const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[a-z-]+|math|emoji|fangsong|-apple-system|blinkmacsystemfont|inherit|initial)$/i;
  const wanted = new Map();
  let animated = root.querySelector("animate,animateTransform,animateMotion,set") !== null;
  const hasPatterns = root.querySelector("pattern") !== null;
  let patterns = false;
  let effects = root.querySelector("filter,mask") !== null;
  const hasMarkers = root.querySelector("marker") !== null;
  /** How many corners a line has, at most. */
  const corners = (el) => {
    const d = el.getAttribute("d");
    if (d === null) return numbers(el.getAttribute("points")) / 2 || 2;
    const each = { c: 6, s: 4, q: 4, a: 7, h: 1, v: 1 };
    let sum = 0;
    for (const [, letter, values] of d.matchAll(/([a-df-z])([^a-df-z]*)/gi))
      sum += Math.max(1, (values.match(/[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?/gi) || []).length / (each[letter.toLowerCase()] || 2));
    return sum;
  };
  const isPattern = (paint) => {
    const id = /^url\\(["']?#([^"')]+)["']?\\)/.exec(paint);
    if (!id) return false;
    const el = root.querySelector("#" + CSS.escape(id[1]));
    return el !== null && el.localName === "pattern";
  };
  const SILENT = new Set(["style", "script", "title", "desc", "metadata"]);
  for (const el of [root, ...root.querySelectorAll("*")]) {
    if (SILENT.has(el.localName)) continue;
    let words = "";
    for (const child of el.childNodes)
      if (child.nodeType === 3 || child.nodeType === 4) words += child.data;
    words = words.trim();
    const style = getComputedStyle(el);
    if (!animated && style.animationName && style.animationName !== "none") animated = true;
    if (!effects && style.filter && style.filter !== "none") effects = true;
    if (hasPatterns && !patterns && (isPattern(style.fill) || isPattern(style.stroke)))
      patterns = true;
    if (hasMarkers && /^(path|line|polyline|polygon)$/.test(el.localName)) {
      let most = 0;
      for (const [value, places] of [[style.markerStart, 1], [style.markerMid, 0], [style.markerEnd, 1]]) {
        const id = /^url\\(["']?#([^"')]+)["']?\\)/.exec(value);
        const sign = id && byId.get(id[1]);
        if (sign) most += (parts.get(sign) || 0) * (places || corners(el));
      }
      if (most > 0) signs.set(el, most);
    }
    if (words === "") continue;
    const list = style.fontFamily.match(/"[^"]*"|'[^']*'|[^,]+/g) || [];
    const first = cssName(list[0] || "");
    if (first === "" || GENERIC.test(first) || provided.has(first.toLowerCase())) continue;
    if (!wanted.has(first)) {
      if (wanted.size >= ${MAX_FONTS_PROBED}) continue;
      wanted.set(first, { stack: style.fontFamily, words: words.slice(0, 60) });
    }
  }

  if (signs.size > 0) {
    const refused = tooMany(partsOf(root));
    if (refused) {
      host.remove();
      return refused;
    }
  }

  if (cut) source = new XMLSerializer().serializeToString(root);
  host.remove();
  // Two probes for each font: plain letters, and the drawing's own (a font for
  // Bengali may hold no "A"). \`./render\` asks which font each was drawn in.
  for (const probe of wanted.values())
    for (const sample of ["Aa", probe.words]) {
      const span = make("p");
      span.className = "${FONT_PROBE_CLASS}";
      span.style.fontFamily = probe.stack;
      span.textContent = sample;
      body.append(span);
    }
  // Laid out now: a page nobody looks at would report no font at all.
  body.getBoundingClientRect();
  const plain = (set) => [...set];
  return {
    ok: true,
    text: changed || cut ? source : null,
    width,
    height,
    links: {
      pictures: plain(links.pictures),
      drawings: plain(links.drawings),
      stylesheets: plain(links.stylesheets),
      pages: plain(links.pages),
    },
    fonts: [...wanted.keys()],
    patterns,
    effects,
    animated,
    scripted,
  };
}`;

/**
 * What can be seen of the drawing, on the page it is printed from: `"ink"`, or
 * `"white"` when all of it is white, `"nothing"` when no point is painted,
 * `"unseen"` when the browser does not let a page look (a drawing with web page
 * text in it), and `"broken"` when it will not draw it. Tile by tile, at its own size
 * and stopping at the first ink, so a full page costs one tile.
 */
export type Look = "ink" | "white" | "nothing" | "unseen" | "broken";
export const LOOK = `async function (address, width, height) {
  const img = new Image();
  img.src = address;
  try {
    await img.decode();
  } catch {
    return "broken";
  }
  const TILE = 2048;
  const canvas = document.createElement("canvas");
  let white = false;
  for (let y = 0; y < height; y += TILE)
    for (let x = 0; x < width; x += TILE) {
      canvas.width = Math.max(1, Math.ceil(Math.min(TILE, width - x)));
      canvas.height = Math.max(1, Math.ceil(Math.min(TILE, height - y)));
      const pen = canvas.getContext("2d", { willReadFrequently: true });
      pen.drawImage(img, -x, -y, width, height);
      let px;
      try {
        px = pen.getImageData(0, 0, canvas.width, canvas.height).data;
      } catch {
        return "unseen";
      }
      for (let i = 0; i < px.length; i += 4)
        if (px[i + 3] > 0) {
          if (px[i] < 250 || px[i + 1] < 250 || px[i + 2] < 250) return "ink";
          white = true;
        }
    }
  return white ? "white" : "nothing";
}`;
