// @vitest-environment jsdom
// @native-canvas
/**
 * What leaves the cleaner, judged by readers that are not ours: the browser's
 * XML parser (jsdom's here) says whether it is XML and what is in it, and Skia
 * draws the recorded page and the delivered one, which must look the same.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  cleanPageSvg,
  familyOf,
  WRITTEN_ATTRIBUTES,
  WRITTEN_ELEMENTS,
} from "./page-svg";
import { MAX_DEPTH, PageRefusedError, readPageSvg } from "./scan";

const DIR = path.join(process.cwd(), "src/tests/fixtures/pdf-to-svg");
const LIMIT = 20 * 1024 * 1024;
const recorded = (name: string) =>
  readFileSync(path.join(DIR, `${name}.svg`), "utf8").replace(/\r\n/g, "\n");
const NAMES = readdirSync(DIR)
  .filter((name) => name.endsWith(".svg"))
  .map((name) => name.replace(/\.svg$/, ""));

const clean = (raw: string) => cleanPageSvg(raw, LIMIT).svg;
const page = (inside: string, size = 'viewBox="0 0 100 100"') =>
  `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" width="100pt" height="100pt" ${size}>\n${inside}\n</svg>\n`;

/** Everything a delivered file may not hold, as a list of what it does hold. */
function unsafe(svg: string): string[] {
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  const found: string[] = [];
  if (doc.getElementsByTagName("parsererror").length > 0) return ["not XML"];
  for (const node of doc.querySelectorAll("*")) {
    if (!(WRITTEN_ELEMENTS as readonly string[]).includes(node.nodeName))
      found.push(`<${node.nodeName}>`);
    for (const { name, value } of node.attributes) {
      if (
        !(WRITTEN_ATTRIBUTES as readonly string[]).includes(name) ||
        /^on/i.test(name)
      )
        found.push(name);
      const spaces =
        name.startsWith("xmlns") &&
        /^http:\/\/www\.w3\.org\/[0-9]+\/(svg|xlink)$/.test(value);
      const picture =
        name === "xlink:href" &&
        node.nodeName === "image" &&
        /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(value);
      const inside = /^url\(#[a-z][0-9]+\)$/.test(value);
      if (
        !spaces &&
        !picture &&
        !inside &&
        /:\/\/|script:|data:|url\(|@import|^\s*#[a-z0-9_]+$/i.test(value) &&
        !/^#[0-9a-f]{6}$/.test(value)
      )
        found.push(`${name}=${value.slice(0, 40)}`);
    }
  }
  for (const inside of doc.childNodes)
    if (inside !== doc.documentElement) found.push(inside.nodeName);
  return found;
}

const why = (raw: string, limit = LIMIT) => {
  try {
    cleanPageSvg(raw, limit);
  } catch (error) {
    if (error instanceof PageRefusedError) return error.why;
    throw error;
  }
  return "delivered";
};

describe("what may leave", () => {
  it("has the recorded pages to look at", () => {
    expect(NAMES.length).toBeGreaterThanOrEqual(8);
  });

  it.each(NAMES)("%s is XML with nothing but shapes in it", (name) => {
    expect(unsafe(clean(recorded(name)))).toEqual([]);
  });

  it("CONTROL: the check sees each kind of thing it is for", () => {
    const wrap = (inside: string) =>
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">${inside}</svg>`;
    expect(unsafe(wrap("<script/>"))).toEqual(["<script>"]);
    expect(unsafe(wrap("<a/>"))).toEqual(["<a>"]);
    expect(unsafe(wrap('<g onload="1"/>'))).toEqual(["onload"]);
    expect(unsafe(wrap('<g href="#x"/>'))).toContain("href");
    expect(unsafe(wrap('<path xlink:href="javascript:1"/>'))).toHaveLength(1);
    expect(unsafe(wrap('<path fill="url(https://a.example/)"/>'))).toHaveLength(
      1,
    );
    expect(
      unsafe(wrap('<image xlink:href="data:image/svg+xml;base64,AA=="/>')),
    ).toHaveLength(1);
    expect(unsafe(wrap('<g style="background:url(//a.example)"/>'))).toEqual([
      "style=background:url(//a.example)",
    ]);
    expect(unsafe("<svg><g></svg>")).toEqual(["not XML"]);
    expect(unsafe(wrap("<path d='&amp;'/>"))).toEqual([]);
  });

  it("drops an element this file does not know, and what is in it", () => {
    const svg = clean(
      page(
        `<script>1</script>
<a xlink:href="https://a.example/"><path d="M1 1H9V9Z"/></a>
<foreignObject><path d="M1 1H9V9Z"/></foreignObject>
<path onclick="1" id="x" class="y" d="M20 20H30V30Z"/>`,
      ),
    );
    expect(unsafe(svg)).toEqual([]);
    expect(svg.match(/<path/g)).toHaveLength(1);
    expect(svg).not.toMatch(/example|onclick|class|id=/);
  });

  it("takes no address where a colour, a picture or a definition stands", () => {
    const path_ = 'd="M20 20H30V30Z"';
    expect(why(page(`<path ${path_} fill="url(https://a.example/#p)"/>`))).toBe(
      "unreadable",
    );
    expect(why(page(`<path ${path_} stroke="javascript:1"/>`))).toBe(
      "unreadable",
    );
    for (const href of [
      "https://a.example/a.png",
      "javascript:1",
      "data:image/svg+xml;base64,PHN2Zy8+",
      "data:text/html;base64,PHN2Zy8+",
    ])
      expect(
        why(page(`<image width="9" height="9" xlink:href="${href}"/>`)),
        href,
      ).not.toBe("delivered");
    expect(
      unsafe(
        clean(
          page(
            '<image width="9" height="9" xlink:href="data:image/png;base64,AA==" onload="1"/>',
          ),
        ),
      ),
    ).toEqual([]);
    const outside = clean(
      page(
        `<use xlink:href="https://a.example/#x"/><g clip-path="url(https://a.example/#c)"><path ${path_}/></g>`,
      ),
    );
    expect(unsafe(outside)).toEqual([]);
    expect(outside).not.toContain("example");
  });

  it("writes a layer's name nowhere, whatever is in it", () => {
    for (const name of [
      "Notes",
      "<b>",
      'a" onclick="1',
      "a & b",
      "]]>",
      "<!--",
      '"><script>1</script><g id="',
      "&#x0001;",
    ]) {
      const svg = clean(
        page(
          `<g id="layer_1" data-name="${name}">\n<path d="M20 20H30V30Z"/>\n</g>`,
        ),
      );
      expect(unsafe(svg), name).toEqual([]);
      expect(svg, name).toMatch(/<path/);
      expect(svg, name).not.toMatch(/data-name|script|onclick|<!/);
    }
  });

  it("writes a font's name with letters and figures only", () => {
    expect(familyOf("ArialMT")).toBe("Arial");
    expect(familyOf("Noto Sans Bengali")).toBe("Noto Sans Bengali");
    expect(familyOf("সোলাইমান")).toBe("'সোলাইমান'");
    expect(familyOf("")).toBe("sans-serif");
    for (const name of [
      'A" onclick="1',
      "A'; background: url(//a.example)",
      '"><script>1</script>',
      "</text><a>",
      "&quot;",
    ]) {
      expect(familyOf(name), name).not.toMatch(/["<>&;:()/=]|[^']'[^']/);
      const svg = clean(
        page(
          `<text xml:space="preserve" transform="matrix(1 0 0 1 0 0)" font-size="9" font-family="${name}" font-weight="bold"><tspan y="50" x="10 20">AB</tspan></text>`,
        ),
      );
      expect(unsafe(svg), name).toEqual([]);
      expect(svg, name).toMatch(/<tspan [^>]*>AB<\/tspan>/);
    }
  });

  it("keeps the text a person typed as text", () => {
    const text = (inside: string) =>
      new DOMParser()
        .parseFromString(
          clean(
            page(
              `<text font-size="9" font-family="A"><tspan y="50" x="10">${inside}</tspan></text>`,
            ),
          ),
          "image/svg+xml",
        )
        .querySelector("tspan")?.textContent;
    expect(text("&lt;script&gt;1&lt;/script&gt;")).toBe("<script>1</script>");
    expect(text("a &amp; b &quot;c&quot;")).toBe('a & b "c"');
    expect(text("]]&gt;")).toBe("]]>");
    // No XML file may hold these: a space keeps the letters' places.
    expect(text("a&#x0001;b&#xffff;c")).toBe("a b c");
    expect(text("&#x0986;&#x1f600;")).toBe("আ😀");
  });

  it("refuses a page that is not what mutool writes", () => {
    for (const raw of [
      "",
      "words",
      "<html></html>",
      "<svg>",
      page("<g>"),
      page("</g><g>"),
      page("<path d='M0 0'/>"),
      page('<path d="M0 0" d="M1 1"/>'),
      page("<!-- a -->"),
      page("<![CDATA[a]]>"),
      `<!DOCTYPE svg>${page("")}`,
      page("") + page(""),
      page("", 'viewBox="0 0 0 10"'),
      page('<path d="M0 0H9V9Z" transform="scale(2)"/>'),
      page('<path d="M0 0H9V9Z" stroke="#000000" stroke-width="1e999"/>'),
      page("<g>".repeat(MAX_DEPTH) + "</g>".repeat(MAX_DEPTH)),
    ])
      expect(why(raw), raw.slice(0, 120)).toBe("unreadable");
    expect(why(page(""))).toBe("delivered");
  });
});

describe("limits", () => {
  it("stops at the bytes one page may have", () => {
    const raw = recorded("letters-as-shapes");
    const { svg } = cleanPageSvg(raw, LIMIT);
    expect(why(raw, svg.length)).toBe("delivered");
    expect(why(raw, svg.length - 1)).toBe("too_large");
  });

  it("stops at a letter that draws with itself, and at letters in a chain", () => {
    expect(
      why(
        page(
          '<defs><g id="a"><use xlink:href="#a"/></g></defs><use xlink:href="#a"/>',
        ),
      ),
    ).toBe("unreadable");
    // Ten times ten times ten..., from a file of two kilobytes.
    const chain = Array.from(
      { length: 12 },
      (_, i) =>
        `<g id="n${i}">${`<use xlink:href="#n${i + 1}"/>`.repeat(10)}</g>`,
    ).join("");
    // The last one draws, or is not there at all.
    for (const end of ['<path id="n12" d="M0 0H9V9Z"/>', ""])
      expect(
        why(page(`<defs>${chain}${end}</defs><use xlink:href="#n0"/>`)),
      ).toBe("too_large");
  });
});

describe("what a cutter or a design program gets", () => {
  it("has each letter as a shape of its own, in its place", () => {
    const { svg, shapes, pictures } = cleanPageSvg(
      recorded("letters-as-shapes"),
      LIMIT,
    );
    expect(svg).not.toMatch(/<use|<symbol|<defs|transform/);
    // The coloured sheet and T, a, l, l.
    expect(shapes).toBe(5);
    expect(pictures).toBe(0);
    expect(svg.match(/<path d="M[0-9.]+ [0-9.]+/g)?.slice(1)).toEqual([
      '<path d="M60.62 80.59',
      '<path d="M84.38 98.53',
      '<path d="M89.57 78.13',
      '<path d="M96.23 78.13',
    ]);
  });

  it("keeps the size in points, with the same numbers in the view", () => {
    for (const [name, width, height] of [
      // A page turned by its own setting is delivered upright.
      ["turned-page-text", 960, 540],
      // A page cut by its own setting has the cut size.
      ["cropped-page-text", 760, 340],
      ["scan", 595.2, 842.4],
    ] as const)
      expect(clean(recorded(name)), name).toContain(
        ` width="${width}pt" height="${height}pt" viewBox="0 0 ${width} ${height}"`,
      );
  });

  it("leaves out what the page's edge or a clip hides", () => {
    const at = (inside: string) =>
      clean(page(inside)).match(/ d="[^"]*"/g) ?? [];
    expect(at('<path d="M200 200H300V300H200Z"/>')).toEqual([]);
    // A rectangle over the edge is made to end there.
    expect(at('<path d="M50 50H300V300H50Z"/>')).toEqual([
      ' d="M50 50h50v50h-50z"',
    ]);
    const clip =
      '<clipPath id="c"><path transform="matrix(1,0,0,1,0,0)" d="M0 0H40V40H0Z" fill-rule="evenodd"/></clipPath>';
    const under = (d: string) => `${clip}<g clip-path="url(#c)">${d}</g>`;
    expect(at(under('<path d="M50 50L60 60L50 60Z"/>'))).toEqual([]);
    expect(at(under('<path d="M10 10L20 20L10 20Z"/>'))).toHaveLength(1);
    expect(clean(page(under('<path d="M10 10L20 20L10 20Z"/>')))).not.toContain(
      "clip",
    );
    // This one is half hidden: here the clip is needed.
    expect(clean(page(under('<path d="M30 30L60 60L30 60Z"/>')))).toMatch(
      /<clipPath id="c1"><path d="M0 0h40v40h-40z" clip-rule="evenodd"\/><\/clipPath>[^]*<g clip-path="url\(#c1\)">/,
    );
  });

  it("leaves out a white sheet under the page, and no other white shape", () => {
    const sheet = '<path d="M0 0H100V100H0Z" fill="#ffffff"/>';
    const word = '<path d="M10 10L20 20L10 20Z"/>';
    expect(cleanPageSvg(page(sheet + word), LIMIT).shapes).toBe(1);
    expect(cleanPageSvg(page(word + sheet), LIMIT).shapes).toBe(2);
    expect(
      cleanPageSvg(page(sheet.replace("100V", "60V") + word), LIMIT).shapes,
    ).toBe(2);
    // What blends with it needs it.
    expect(
      cleanPageSvg(
        page(`${sheet}<g style="mix-blend-mode:multiply">${word}</g>`),
        LIMIT,
      ).shapes,
    ).toBe(2);
  });

  it("knows a page that is only a picture", () => {
    expect(cleanPageSvg(recorded("scan"), LIMIT)).toMatchObject({
      shapes: 0,
      pictures: 1,
    });
    // A black and white scan: a sheet of ink seen through a picture.
    const { shapes, pictures } = cleanPageSvg(
      recorded("masked-picture"),
      LIMIT,
    );
    expect([shapes, pictures]).toEqual([0, 1]);
    expect(cleanPageSvg(recorded("even-odd-shapes"), LIMIT).pictures).toBe(0);
  });

  it("writes text as text when asked, letter by letter in its place", () => {
    expect(clean(recorded("cropped-page-text"))).toContain(
      'font-family="Helvetica" font-size="24"><tspan x="130 147.328 155.32 168.664 182.008 195.352 208.696" y="-240">Cropped</tspan></text>',
    );
  });
});

/* ------------------------------ drawn ------------------------------ */

interface Canvas {
  getContext(kind: "2d"): CanvasRenderingContext2D;
}
interface Skia {
  createCanvas(width: number, height: number): Canvas;
  loadImage(svg: Buffer): Promise<{ width: number; height: number }>;
}
const here = createRequire(path.join(process.cwd(), "package.json"));
const skia = createRequire(here.resolve("pdfjs-dist/package.json"))(
  "@napi-rs/canvas",
) as Skia;

async function drawn(svg: string) {
  const picture = await skia.loadImage(Buffer.from(svg));
  const { width, height } = picture;
  const ctx = skia.createCanvas(width, height).getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(picture as unknown as CanvasImageSource, 0, 0);
  return { width, height, data: ctx.getImageData(0, 0, width, height).data };
}
/** Pixels that differ, and pixels that are not white. */
async function compare(a: string, b: string) {
  const [one, two] = [await drawn(a), await drawn(b)];
  expect([one.width, one.height]).toEqual([two.width, two.height]);
  let differ = 0;
  let ink = 0;
  for (let i = 0; i < one.data.length; i += 4) {
    const off = [0, 1, 2].some(
      (c) => Math.abs(one.data[i + c]! - two.data[i + c]!) > 48,
    );
    if (off) differ++;
    if (Math.min(...two.data.slice(i, i + 3)) < 200) ink++;
  }
  return { differ, ink };
}

describe("drawn beside the page mutool wrote", () => {
  // Skia draws no masks, so `masked-picture` cannot be judged here.
  it.each(["even-odd-shapes", "see-through-shapes", "letters-as-shapes"])(
    "%s looks the same",
    async (name) => {
      const { differ, ink } = await compare(
        recorded(name),
        clean(recorded(name)),
      );
      expect(ink).toBeGreaterThan(500);
      expect(differ).toBe(0);
    },
  );

  it("CONTROL: a shape one point off is seen", async () => {
    const raw = recorded("letters-as-shapes");
    const { differ } = await compare(
      raw,
      clean(raw.replace(",50,100)", ",52,100)")),
    );
    expect(differ).toBeGreaterThan(20);
  });

  it("keeps the hole in an even-odd clip open", async () => {
    const svg = clean(
      page(
        `<clipPath id="c"><path d="M10 10H90V90H10ZM30 30H70V70H30Z" fill-rule="evenodd"/></clipPath><g clip-path="url(#c)"><path d="M0 0H100V100H0Z" fill="#cc0000"/></g>`,
      ),
    );
    const { width, height, data } = await drawn(svg);
    const red = (x: number, y: number) =>
      data[(Math.floor(y * height) * width + Math.floor(x * width)) * 4 + 1]! <
      100;
    expect(red(0.2, 0.2)).toBe(true);
    expect(red(0.5, 0.5)).toBe(false);
    expect(red(0.05, 0.05)).toBe(false);
  });
});

it("reads the names of the page's layers without ending there", () => {
  const root = readPageSvg(
    page('<g id="layer_1" data-name="a"b">\n<path d="M0 0"/></g>'),
  );
  expect(root.children[0]?.children[0]?.name).toBe("path");
});
