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
      /** Its size is in px, or in no unit at all: how long a px is, is a choice. */
      pixels: boolean;
      /** How many of its px are an inch, when that is known and not 96. */
      density?: 72 | 90;
      /** Lines that keep their width at every scale (`vector-effect`). */
      steady: boolean;
      /** A filter lies over text, which Chromium then prints as a picture. */
      textInEffects: boolean;
      /**
       * It holds writing whose letters join or change places (Bengali, Hindi,
       * Tamil, Khmer). Chromium writes the real letters beside such text in a
       * page of its own, but not in a picture (seen 2026-12-28): it looks
       * right and is copied wrong.
       */
      joinedLetters: boolean;
    };

/** The class of a font probe; two for each font, in the order of `fonts`. */
export const FONT_PROBE_CLASS = "pdfxyz-font-probe";
/** Fonts looked up for one drawing; more than that are not reported. */
export const MAX_FONTS_PROBED = 40;

/**
 * Reads the drawing with the browser's own XML parser: is it an SVG, how large
 * is it, what does it only link to, which fonts does its text ask for.
 *
 * It changes five things, and only when they are there:
 *   - a namespace left out is written in (`xmlns`, or a prefix's), which files
 *     cut out of a web page need;
 *   - a linked picture loses its link. It is never fetched, and Chromium would
 *     draw its broken-picture sign, which is not in the drawing;
 *   - a drawing that states no size and no viewBox gets both, as large as what
 *     it draws. 300 by 150 px, the browser's default, cuts larger ones;
 *   - a long thin drawing fills its page from end to end. Chromium keeps a side
 *     to 1/64 px, and fitting a 3 m banner of 20 mm to that lost half a mm;
 *   - a gradient that repeats is written out, one round after the other.
 *     Chromium prints a repeating one as a small program that PDF readers draw
 *     flat (pdf.js) or not at all (Windows, both seen 2026-12-28), and
 *     PowerPoint calls every plain one repeating.
 */
export const INSPECT = `function (text) {
  const SVG = "http://www.w3.org/2000/svg";
  const XHTML = "http://www.w3.org/1999/xhtml";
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

  // It is read on a live page, where web page parts in it would act: a <meta>
  // sends the page to another address, and a form's fields answer in place of
  // the form's own properties (form.childNodes). In a picture they do
  // neither, so what is read here goes without them.
  const htmlTags = (name) => [...root.getElementsByTagNameNS(XHTML, name)];
  for (const el of [...htmlTags("meta"), ...htmlTags("base")]) el.remove();
  for (const el of htmlTags("link"))
    if (!/(^|\\s)stylesheet(\\s|$)/i.test(el.rel)) el.remove();
  for (const form of htmlTags("form")) {
    const { getAttribute, replaceWith } = Element.prototype;
    const div = doc.createElementNS(XHTML, "div");
    for (const name of ["id", "class", "style"]) {
      const value = getAttribute.call(form, name);
      if (value !== null) div.setAttribute(name, value);
    }
    const inside = doc.createRange();
    inside.selectNodeContents(form);
    div.append(inside.extractContents());
    replaceWith.call(form, div);
  }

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
  /** The addresses in a style or a paint: one with a #part is of a drawing. */
  const paints = (css) => {
    for (const [, a, b, c] of css.replace(/\\bcursor\\s*:[^;]*/gi, "").matchAll(/url\\(\\s*(?:"([^"]*)"|'([^']*)'|([^()"'\\s]*))/gi)) {
      const address = a ?? b ?? c;
      if (outside(address)) links[address.includes("#") ? "drawings" : "pictures"].add(address.trim());
    }
  };
  const PAINTED = ["style", "fill", "stroke", "filter", "mask", "clip-path", "marker-start", "marker-mid", "marker-end"];
  let cut = false;
  for (const el of root.querySelectorAll("*")) {
    for (const name of PAINTED) {
      const value = el.getAttribute(name);
      if (value !== null && value.includes("(")) paints(value);
    }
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
  const scripted = root.getElementsByTagNameNS("*", "script").length > 0 ||
    root.hasAttribute("onload") || root.querySelector("[onload]") !== null;

  // Illustrator counts 72 px to an inch and Inkscape counted 90 before 0.92.
  // Neither writes it down, so it is told from who made the file.
  let density = root.hasAttribute("data-name") ? 72 : undefined;
  for (const node of doc.childNodes)
    if (node.nodeType === 8 && /Generator: Adobe Illustrator/.test(node.data)) density = 72;
  if (/^0\\.(?:\\d|[0-8]\\d|91)(?!\\d)/.test(root.getAttribute("inkscape:version") || "")) density = 90;

  // Its styles are worked out by the browser, on this page.
  const host = make("div");
  host.style.cssText = "display:none;font-family:serif";
  body.append(host);
  root = doc0.adoptNode(root);
  host.append(root);

  const provided = new Set();
  const cssName = (name) => name.trim().replace(/^["']|["']$/g, "");
  const used = (selector) => {
    const of = selector.replace(/::?(before|after)/g, "");
    try {
      return root.matches(of) || root.querySelector(of) !== null;
    } catch {
      return false;
    }
  };
  const readRules = (rules) => {
    for (const rule of rules) {
      const kind = rule.constructor.name;
      if (kind === "CSSImportRule") {
        if (outside(rule.href)) links.stylesheets.add(rule.href);
      } else if (kind === "CSSFontFaceRule") {
        if (/url\\(\\s*["']?data:/i.test(rule.style.getPropertyValue("src")))
          provided.add(cssName(rule.style.getPropertyValue("font-family")).toLowerCase());
      } else {
        if (rule.selectorText && rule.style.cssText.includes("url(") && used(rule.selectorText))
          paints(rule.style.cssText);
        if (rule.cssRules && rule.cssRules.length) readRules(rule.cssRules);
      }
    }
  };
  for (const style of root.querySelectorAll("style"))
    if (style.sheet) readRules(style.sheet.cssRules);

  // Its own size: absolute units as the browser computes them; percent and
  // nothing at all from the viewBox; one side from the other by its shape.
  const PHYSICAL = /(mm|cm|in|pt|pc|q)\\s*$/i;
  const pixels = !["width", "height"].some((name) =>
    PHYSICAL.test(root.style[name] || root.getAttribute(name) || ""));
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

  // What 1/64 px of the short side takes off the long one, in px.
  const lost = 1 / 64 / Math.min(width, height);
  if (boxed && lost * Math.max(width, height) > 0.25 &&
    Math.abs((width * box.height) / (height * box.width) - 1) < 2 * lost) {
    root.setAttribute("preserveAspectRatio", "none");
    cut = true;
  }

  // A paper size in points, as Figma and InDesign give it, is 72 to an inch too.
  const PAPERS = [[420, 595], [595, 842], [842, 1191], [1191, 1684], [1684, 2384], [2384, 3370], [612, 792], [612, 1008], [792, 1224]];
  if (!density && PAPERS.some(([a, b]) =>
    Math.abs(Math.min(width, height) - a) < 1 && Math.abs(Math.max(width, height) - b) < 1)) density = 72;

  // One walk for its fonts, its patterns and its CSS animations.
  const GENERIC = /^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[a-z-]+|math|emoji|fangsong|-apple-system|blinkmacsystemfont|inherit|initial)$/i;
  const wanted = new Map();
  const styled = [];
  const hasPatterns = root.querySelector("pattern") !== null;
  // Another SVG inside it is printed in the same way.
  let patterns = false;
  for (const image of root.querySelectorAll("image")) {
    const held = /^\\s*data:image\\/svg\\+xml([^,]*),([^]*)/i.exec(image.getAttribute("href") ?? image.getAttributeNS(XLINK, "href") ?? "");
    if (!held || patterns) continue;
    try {
      const inner = /;base64/i.test(held[1]) ? atob(held[2].replace(/\\s+/g, "")) : decodeURIComponent(held[2]);
      patterns = /<(?:[\\w.-]+:)?pattern[\\s>]/.test(inner);
    } catch {}
  }
  let effects = root.querySelector("filter,mask") !== null;
  let steady = false;
  let textInEffects = false;
  let joinedLetters = false;
  /** A layer that is switched off asks for no font. */
  const hidden = new Set();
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
  const GRADIENTS = [...root.querySelectorAll("linearGradient,radialGradient")];
  const repeating = GRADIENTS.some((g) => /^(reflect|repeat)$/.test(g.getAttribute("spreadMethod") || ""));
  const writeOutGradients = () => {
    const POINTS = {
      linearGradient: { x1: "0%", y1: "0%", x2: "100%", y2: "0%" },
      radialGradient: { cx: "50%", cy: "50%", r: "50%", fx: "", fy: "", fr: "0%" },
    };
    /** A gradient takes what it does not say from the one it links to. */
    const whole = (g) => {
      const chain = [];
      for (let at = g; at && !chain.includes(at); ) {
        chain.push(at);
        const address = (at.getAttribute("href") ?? at.getAttributeNS(XLINK, "href") ?? "").trim();
        const next = address[0] === "#" ? byId.get(address.slice(1)) : null;
        at = GRADIENTS.includes(next) ? next : null;
      }
      const say = (name) => chain.find((c) => c.hasAttribute(name))?.getAttribute(name);
      const stopsOf = (c) => [...c.children].filter((x) => x.localName === "stop");
      const points = {};
      for (const [name, otherwise] of Object.entries(POINTS[g.localName])) points[name] = say(name) ?? otherwise;
      if (points.fx === "") points.fx = points.cx;
      if (points.fy === "") points.fy = points.cy;
      return {
        g,
        points,
        linked: chain.length > 1,
        units: say("gradientUnits") || "objectBoundingBox",
        transform: say("gradientTransform") || "",
        spread: say("spreadMethod") || "pad",
        stops: stopsOf(chain.find((c) => stopsOf(c).length > 0) || g),
      };
    };
    const all = GRADIENTS.map(whole);
    const again = new Map(all.filter((a) => /^(reflect|repeat)$/.test(a.spread) && a.stops.length > 1).map((a) => [a.g, { ...a, boxes: [] }]));
    if (again.size === 0) return false;
    // Written out, a small file may not become a large one: past this many
    // stops the rest stays as it is.
    let room = 50_000 - all.reduce((n, a) => n + (a.linked ? a.stops.length : 0), 0);
    if (room < 0) return false;

    // Where each is seen: the corners of what it paints.
    host.style.cssText = "position:absolute;left:0;top:0;visibility:hidden;font-family:serif";
    for (const el of root.querySelectorAll("path,rect,circle,ellipse,line,polyline,polygon,text,tspan,textPath")) {
      const style = getComputedStyle(el);
      for (const paint of [style.fill, style.stroke]) {
        const id = /^url\\(["']?#([^"')]+)["']?\\)/.exec(paint);
        const user = id && again.get(byId.get(id[1]));
        if (!user) continue;
        // Chromium knows it for a shape that is not shown too, which may be copied.
        const box = (el.closest("text") || el).getBBox();
        const edge = style.stroke === "none" ? 0 : 2 * (parseFloat(style.strokeWidth) || 0);
        user.boxes.push({ x: box.x, y: box.y, w: box.width, h: box.height, edge });
      }
    }
    for (const a of all)
      if (a.linked || again.has(a.g)) {
        const { g } = a;
        const copies = a.stops.map((x) => x.cloneNode(true));
        for (const old of [...g.children]) if (old.localName === "stop") old.remove();
        for (const copy of copies) copy.removeAttribute("id");
        g.append(...copies);
        g.removeAttribute("href");
        g.removeAttributeNS(XLINK, "href");
        for (const [name, value] of Object.entries(a.points)) g.setAttribute(name, value);
        g.setAttribute("gradientUnits", a.units);
        if (a.transform) g.setAttribute("gradientTransform", a.transform);
        g.setAttribute("spreadMethod", a.spread);
      }
    for (const { g, points, units, spread, boxes } of again.values()) {
      const inBox = units !== "userSpaceOnUse";
      const p = {};
      for (const [name, value] of Object.entries(points))
        p[name] = inBox ? parseFloat(value) / (/%\\s*$/.test(value) ? 100 : 1) : g[name].baseVal.value;
      if (p.fr > 0) continue;
      const matrix = g.gradientTransform.baseVal.consolidate()?.matrix;
      let back;
      try {
        back = matrix ? matrix.inverse() : null;
      } catch {
        continue;
      }
      const line = [p.x2 - p.x1, p.y2 - p.y1];
      const long = line[0] ** 2 + line[1] ** 2;
      const narrow = p.r - Math.hypot(p.cx - p.fx, p.cy - p.fy);
      const linear = g.localName === "linearGradient";
      if (!(linear ? long > 0 : narrow > 0)) continue;
      let first = 0;
      let last = 1;
      const see = (x, y) => {
        const [px, py] = back ? [back.a * x + back.c * y + back.e, back.b * x + back.d * y + back.f] : [x, y];
        const t = linear
          ? ((px - p.x1) * line[0] + (py - p.y1) * line[1]) / long
          : Math.hypot(px - p.fx, py - p.fy) / narrow;
        // A hair over a whole round is not another round.
        first = Math.min(first, Math.floor(t + 1e-4));
        last = Math.max(last, Math.ceil(t - 1e-4));
      };
      for (const box of boxes) {
        const over = (side) => (side > 0 ? box.edge / side : 0);
        const [x0, y0, x1, y1] = inBox
          ? [-over(box.w), -over(box.h), 1 + over(box.w), 1 + over(box.h)]
          : [box.x - box.edge, box.y - box.edge, box.x + box.w + box.edge, box.y + box.h + box.edge];
        for (const x of [x0, x1]) for (const y of [y0, y1]) see(x, y);
      }
      const rounds = last - first;
      const stops = [...g.children].filter((x) => x.localName === "stop");
      const written = rounds * (stops.length + 2);
      if (!(written <= Math.min(8_000, room))) continue;
      room -= written;
      let least = 0;
      const places = stops.map((x) => {
        const said = x.getAttribute("offset") || "0";
        const n = (parseFloat(said) || 0) / (/%\\s*$/.test(said) ? 100 : 1);
        return (least = Math.max(least, Math.min(1, Math.max(0, n))));
      });
      // One round, from its very start to its very end.
      const round = [[0, stops[0]], ...stops.map((x, i) => [places[i], x]), [1, stops.at(-1)]];
      const turned = round.map(([at, x]) => [1 - at, x]).reverse();
      for (const x of stops) x.remove();
      for (let n = first; n < last; n++)
        for (const [at, x] of spread === "reflect" && n % 2 !== 0 ? turned : round) {
          const copy = x.cloneNode(true);
          copy.setAttribute("offset", String((n - first + at) / rounds));
          g.append(copy);
        }
      const put = (name, value) => g.setAttribute(name, String(value));
      if (linear) {
        put("x1", p.x1 + first * line[0]);
        put("y1", p.y1 + first * line[1]);
        put("x2", p.x1 + last * line[0]);
        put("y2", p.y1 + last * line[1]);
      } else {
        put("fx", p.fx);
        put("fy", p.fy);
        put("cx", p.fx + last * (p.cx - p.fx));
        put("cy", p.fy + last * (p.cy - p.fy));
        put("r", last * p.r);
      }
      g.setAttribute("spreadMethod", "pad");
    }
    host.style.cssText = "display:none;font-family:serif";
    return true;
  };
  /**
   * The page is printed some time after it opens, a long time for a large
   * drawing, and what moves has moved on by then: a square that crosses the page
   * in four seconds was printed 35 px along after one. So it is held at its
   * start. An animation in a style can be paused. The drawing's own can not, so
   * all its times are written this many times longer: what is seen at the start
   * stays the same. Stopping the page's clock stops the browser with it.
   */
  const SLOWER = 1e6;
  const LONGEST = 1e11;
  const UNITS = { h: 3600, min: 60, ms: 0.001 };
  const holdAtStart = () => {
    for (const el of styled) el.style?.setProperty("animation-play-state", "paused", "important");
    // "2s", "-1.5", "00:00:02", and the time after "other.end+" or "click-".
    const TIME = /^([+-]?\\s*|.+[+-]\\s*)((?:\\d\\d:)?\\d\\d:\\d\\d(?:\\.\\d+)?|(?:\\d+(?:\\.\\d*)?|\\.\\d+)(h|min|ms|s)?)$/;
    const longer = (one) =>
      one.trim().replace(TIME, (_, before, time, unit) => {
        const seconds = time.includes(":")
          ? time.split(":").reduce((sum, n) => 60 * sum + Number(n), 0)
          : parseFloat(time) * (UNITS[unit] || 1);
        return before + Math.min(LONGEST, seconds * SLOWER).toFixed(3) + "s";
      });
    for (const el of root.querySelectorAll("animate,animateTransform,animateMotion,set,discard"))
      for (const name of ["begin", "end", "dur", "repeatDur", "max"]) {
        const value = el.getAttribute(name);
        if (value !== null) el.setAttribute(name, value.split(";").map(longer).join(";"));
      }
  };
  const SILENT = new Set(["style", "script", "title", "desc", "metadata"]);
  for (const el of [root, ...root.querySelectorAll("*")]) {
    if (SILENT.has(el.localName)) continue;
    let words = "";
    for (const child of el.childNodes)
      if (child.nodeType === 3 || child.nodeType === 4) words += child.data;
    words = words.trim();
    const style = getComputedStyle(el);
    if (style.display === "none" || hidden.has(el.parentElement)) hidden.add(el);
    if (style.vectorEffect === "non-scaling-stroke") steady = true;
    if (!textInEffects && !hidden.has(el) && style.filter && style.filter !== "none")
      textInEffects = [el, ...el.querySelectorAll("text,foreignObject")].some(
        (t) => /^(text|tspan|foreignObject)$/.test(t.localName) && t.textContent.trim() !== "");
    if (style.animationName && style.animationName !== "none") styled.push(el);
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
    if (words === "" || hidden.has(el)) continue;
    if (/[\\u0900-\\u0dff\\u1000-\\u109f\\u1780-\\u17ff]/.test(words)) joinedLetters = true;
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

  if (repeating && writeOutGradients()) cut = true;

  const animated = styled.length > 0 || root.querySelector("animate,animateTransform,animateMotion,set") !== null;
  if (animated) {
    holdAtStart();
    cut = true;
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
    pixels,
    ...(pixels && density ? { density } : {}),
    steady,
    textInEffects,
    joinedLetters,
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
