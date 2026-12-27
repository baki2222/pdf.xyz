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
  fontOf,
  WRITTEN_ATTRIBUTES,
  WRITTEN_ELEMENTS,
} from "./page-svg";
import { FOUR_INKS_JPEG, QUARTER_TURN_JPEG } from "./proof-pictures";
import { mutoolTiles } from "@/tests/mutool-tile";
import { LetterPaints } from "./letter-outlines";
import { PROOF_TILES, tilesProblem } from "./proof-tiles";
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
      const inside = /^url\(#[cmp][0-9]+-[0-9a-f]{8}\)$/.test(value);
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

  // Every value of every kind of element, each in turn made to end its own
  // quotes: a layer's name can bring any of them (`./scan`).
  it("lets no value end the quotes it is written in", () => {
    const words = page(
      `<defs><mask id="m"><path d="M0 0H9V9Z" fill="#ffffff"/></mask><clipPath id="c"><path d="M0 0H50V50L1 40Z"/></clipPath></defs>
<g opacity=".5" style="mix-blend-mode:multiply" mask="url(#m)" clip-path="url(#c)">
<text fill="#ff0000" stroke="none" fill-opacity=".5" xml:space="preserve" transform="matrix(1 0 0 1 0 0)" font-size="9" font-family="A" font-weight="bold"><tspan y="50" x="10 20">AB</tspan></text>
<path stroke="#ff0000" stroke-width="2" stroke-linecap="round" stroke-linejoin="bevel" stroke-miterlimit="3" stroke-dasharray="1,2" stroke-dashoffset="1" stroke-opacity=".5" fill="none" d="M0 0H9V9Z"/>
</g>`,
    );
    const pages = [
      words,
      mutoolTiles(PROOF_TILES, { inForms: true }),
      ...NAMES.map(recorded).filter((raw) => raw.length < 200_000),
    ];
    const poison = "&quot; onload=&quot;alert(1)&quot; x=&quot;";
    const places = new Set<string>();
    let delivered = 0;
    for (const raw of pages)
      for (const tag of raw.matchAll(/<([a-zA-Z]+)( [^<>]*)>/g))
        for (const one of tag[2]!.matchAll(/ ([\w:-]+)="([^"]*)"/g)) {
          const [whole, attribute, value] = one as unknown as string[];
          const place = `${tag[1]} ${attribute}`;
          if (places.has(place)) continue;
          places.add(place);
          const at = tag.index + 1 + tag[1]!.length + one.index;
          for (const bad of [poison, value + poison, `url(#${poison}`]) {
            const changed = `${raw.slice(0, at)} ${attribute}="${bad}"${raw.slice(at + whole!.length)}`;
            for (const letters of [null, new LetterPaints(raw)])
              try {
                const { svg } = cleanPageSvg(
                  changed,
                  LIMIT,
                  undefined,
                  letters,
                );
                expect(unsafe(svg), `${place}=${bad}`).toEqual([]);
                delivered++;
              } catch (error) {
                if (!(error instanceof PageRefusedError)) throw error;
              }
          }
        }
    expect(places.size).toBeGreaterThan(40);
    expect(places).toContain("text fill");
    expect(delivered).toBeGreaterThan(40);
  });

  it("takes no address where a colour, a picture or a definition stands", () => {
    const path_ = 'd="M20 20H30V30Z"';
    expect(why(page(`<path ${path_} fill="url(https://a.example/#p)"/>`))).toBe(
      "unreadable",
    );
    expect(why(page(`<path ${path_} stroke="javascript:1"/>`))).toBe(
      "unreadable",
    );
    expect(why(page(`<path ${path_} fill="url(#a b)"/>`))).toBe("unreadable");
    // mutool never fills letters with a pattern, so nobody makes one for them.
    expect(
      why(
        page(
          '<text fill="url(#a)" font-size="9" font-family="A"><tspan y="50" x="10">A</tspan></text>',
        ),
      ),
    ).toBe("unreadable");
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

  it("a layer's name that ends its own quotes adds a known shape or no page, never more", () => {
    // What 1.21.1 writes for a layer named so (`./scan` says why it ends early).
    const named = (name: string) =>
      page(
        `<g id="layer_1" data-name="${name}">\n<path d="M20 20H30V30Z"/>\n</g>`,
      );
    const odd = [
      'x">\n<script>1</script><g data-name="y',
      'x">\n<path d="M0 0H9V9Z" onclick="1"/><g data-name="y',
      'x">\n<a xlink:href="javascript:1"><path d="M0 0H9V9Z"/></a>',
      'x">\n</g>',
    ];
    const answers = odd.map((name) => why(named(name)));
    // Both answers are among them, so neither half of this proves nothing.
    expect(new Set(answers)).toEqual(new Set(["delivered", "unreadable"]));
    odd.forEach((name, n) => {
      if (answers[n] !== "delivered") return;
      const svg = clean(named(name));
      expect(unsafe(svg), name).toEqual([]);
      expect(svg, name).not.toMatch(/script|onclick/);
    });
  });

  it("writes a font's name with letters and figures only", () => {
    const familyOf = (name: string) => fontOf(name).family;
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

  it("names a font as a computer lists it, then as the PDF does", () => {
    // Every spelling the recorded pages have, and what PDFs of Word write.
    const plain = { bold: false, italic: false };
    for (const [name, font] of [
      ["Aptos", { family: "Aptos", ...plain }],
      ["Aptos Display", { family: "Aptos Display", ...plain }],
      ["Aptos,Bold", { family: "Aptos", bold: true, italic: false }],
      ["Calibri,BoldItalic", { family: "Calibri", bold: true, italic: true }],
      ["Georgia-Italic", { family: "Georgia", bold: false, italic: true }],
      ["Arial-BoldMT", { family: "Arial", bold: true, italic: false }],
      ["NirmalaUI", { family: "Nirmala UI, NirmalaUI", ...plain }],
      ["ArialNarrow", { family: "Arial Narrow, ArialNarrow", ...plain }],
      ["NotoSans", { family: "Noto Sans, NotoSans", ...plain }],
      [
        "NotoSansBengali",
        { family: "Noto Sans Bengali, NotoSansBengali", ...plain },
      ],
      [
        "LiberationSerif",
        { family: "Liberation Serif, LiberationSerif", ...plain },
      ],
      ["PTSans", { family: "PT Sans, PTSans", ...plain }],
      ["TimesNewRomanPSMT", { family: "Times New Roman", ...plain }],
      ["SymbolMT", { family: "Symbol", ...plain }],
      ["DejaVuSans", { family: "DejaVu Sans", ...plain }],
      // A word of its own, not a style.
      ["Bold", { family: "Bold", ...plain }],
    ] as const)
      expect(fontOf(name), name).toEqual(font);
    const svg = clean(
      page(
        '<text font-size="9" font-family="Aptos,Bold"><tspan y="50" x="10">A</tspan></text>',
      ),
    );
    expect(svg).toContain(
      'font-family="Aptos" font-size="9" font-weight="bold"',
    );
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
    // Nor when they stand there as they are.
    const raw = [1, 0xfffe, 0xd800].map((code) => String.fromCharCode(code));
    expect(text(raw.join("x"))).toBe(" x x ");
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

  /** A letter with a clip of `points`, used `uses` times over the page. */
  const clippedLetter = (points: number, uses: number) =>
    page(
      `<defs><g id="a"><clipPath id="c"><path d="M0 0${"L9 1L1 9".repeat(points / 2)}Z"/></clipPath><g clip-path="url(#c)"><path d="M0 0H9V9Z"/></g></g></defs>${'<use xlink:href="#a"/>'.repeat(uses)}`,
    );

  it("counts a clip's points as work, each time it is used", () => {
    expect(why(clippedLetter(20, 50))).toBe("delivered");
    // 20,000 points 500 times: 20 million numbers from a small file.
    expect(why(clippedLetter(20_000, 500))).toBe("too_large");
  });

  it("asks the time while it works, and ends the page when it is over", () => {
    const asked = (raw: string) => {
      let looks = 0;
      let answer = "delivered";
      try {
        cleanPageSvg(raw, LIMIT, () => ++looks > 3);
      } catch (error) {
        answer = (error as PageRefusedError).why;
      }
      return [answer, looks];
    };
    // Points of clips, plain shapes, and shapes inside many clips.
    const shapes = '<path d="M0 0H9V9Z"/>'.repeat(12_000);
    const open = '<g clip-path="url(#c)">'.repeat(12);
    for (const raw of [
      clippedLetter(20_000, 20),
      page(shapes),
      page(
        `<clipPath id="c"><path d="M0 0L99 1L50 99Z"/></clipPath>${open}${'<path d="M9 9H10V10Z"/>'.repeat(5000)}${"</g>".repeat(12)}`,
      ),
    ])
      expect(asked(raw)).toEqual(["too_slow", 4]);
    // A small page is done before anybody looks.
    expect(asked(recorded("letters-as-shapes"))).toEqual(["delivered", 0]);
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

  it("gives two pages that stand in one web page no name twice", () => {
    const names = (svg: string) =>
      Array.from(svg.matchAll(/ id="([^"]+)"/g), ([, id]) => id!);
    const half = (d: string) =>
      clean(
        page(
          `<clipPath id="c"><path d="M0 0H40V40H0Z"/></clipPath><g clip-path="url(#c)"><path d="${d}"/></g>`,
        ),
      );
    const files = [
      ...NAMES.map((name) => clean(recorded(name))),
      half("M30 30L60 60L30 60Z"),
      half("M30 30L61 61L30 61Z"),
    ];
    // Health: more than one file has a clip, a mask or a pattern in it.
    expect(files.filter((svg) => names(svg).length > 0)).toHaveLength(3);
    const all = files.flatMap(names);
    expect(new Set(all).size).toBe(all.length);
    for (const svg of files)
      for (const [, id] of svg.matchAll(/url\(#([^)]+)\)/g))
        expect(names(svg)).toContain(id);
    // The same page gives the same file.
    expect(half("M30 30L60 60L30 60Z")).toBe(half("M30 30L60 60L30 60Z"));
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
      /<clipPath id="(c1-[0-9a-f]{8})"><path d="M0 0h40v40h-40z" clip-rule="evenodd"\/><\/clipPath>[^]*<g clip-path="url\(#\1\)">/,
    );
  });

  it("draws what reaches to the end of the world, as the PDF does", async () => {
    const box = '<path d="M40 40H60V60H40Z" fill="#cc0000"/>';
    for (const far of ["100000000", "1e+15", "3e+38"]) {
      const { svg, shapes } = cleanPageSvg(
        page(
          `<clipPath id="c"><path d="M-${far}-${far}H${far}V${far}H-${far}Z"/></clipPath><g clip-path="url(#c)">${box}</g>`,
        ),
        LIMIT,
      );
      // The clip hides nothing, so it is not in the file.
      expect([shapes, svg.includes("clip")], far).toEqual([1, false]);
    }
    // A band that crosses the page, straight and aslant, beside a near shape.
    for (const band of [
      "M-20000000 20H20000000V30H-20000000Z",
      // From far away back to a place on the page: it is that place still.
      "M-100000001 70L50.5 70L50.5 90Z",
      "M-20000000-20000000L20000000 20000000L20000010 20000000L-19999990-20000000Z",
    ]) {
      const raw = page(`<path d="${band}" fill="#0000cc"/>${box}`);
      const { differ, ink } = await compare(raw, clean(raw));
      expect(ink, band).toBeGreaterThan(500);
      expect(differ, band).toBe(0);
    }
    // No number at all is still no page.
    expect(why(page('<path d="M0 0H1e999V9Z"/>'))).toBe("delivered");
    expect(
      why(page('<path transform="matrix(1,0,0,1,1e999,0)" d="M0 0H9V9Z"/>')),
    ).toBe("unreadable");
  });

  it("gives a line of no width the thinnest one", () => {
    const line = (more: string) =>
      /stroke-width="([^"]+)"/.exec(
        clean(
          page(
            `<path d="M10 10H90" fill="none" stroke="#000000" stroke-width="0" ${more}/>`,
          ),
        ),
      )?.[1];
    expect(line("")).toBe(".25");
    // The width is the same whatever the line was made larger by.
    expect(line('transform="matrix(.1,0,0,.1,0,0)"')).toBe(".25");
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

  it("does not call a shape in a gradient a picture, as a scan is", () => {
    const image =
      '<image width="90" height="90" xlink:href="data:image/png;base64,AA=="/>';
    const under = (d: string) =>
      cleanPageSvg(
        page(
          `<clipPath id="c"><path d="${d}"/></clipPath><g clip-path="url(#c)">${image}</g>`,
        ),
        LIMIT,
      );
    // A logo's outline with a gradient in it: the outline is in the file.
    expect(under("M50 10L90 90L10 90Z")).toMatchObject({
      shapes: 1,
      pictures: 1,
    });
    // A photo cut to a rectangle is a photo.
    expect(under("M10 10H50V50H10Z")).toMatchObject({ shapes: 0, pictures: 1 });
  });

  it("writes a photo without what a browser would turn it by", () => {
    const image = (bytes: Uint8Array) =>
      page(
        `<image width="16" height="16" xlink:href="data:image/jpeg;base64,\n${Buffer.from(bytes).toString("base64")}"/>`,
      );
    expect(Buffer.from(QUARTER_TURN_JPEG).includes("Exif")).toBe(true);
    const out = clean(image(QUARTER_TURN_JPEG));
    const bytes = Buffer.from(/base64,([^"]+)/.exec(out)![1]!, "base64");
    expect(bytes.includes("Exif")).toBe(false);
    // The pixels are the same bytes: from the first table to the end.
    const pixels = (from: Uint8Array) => {
      const all = Buffer.from(from);
      return all.subarray(all.indexOf(Buffer.from([0xff, 0xdb])));
    };
    expect(pixels(bytes).equals(pixels(QUARTER_TURN_JPEG))).toBe(true);
    // Four inks look like anything in a browser: no page rather than a wrong one.
    expect(why(image(FOUR_INKS_JPEG))).toBe("unreadable");
  });

  it("writes text as text when asked, letter by letter in its place", () => {
    expect(clean(recorded("cropped-page-text"))).toContain(
      'font-family="Helvetica" font-size="24"><tspan x="130 147.328 155.32 168.664 182.008 195.352 208.696" y="-240">Cropped</tspan></text>',
    );
  });

  // What the tool page says of Arabic and Hebrew. mutool 1.21.1 wrote this for
  // a Word file's Hebrew: the word's last letter first, at the smallest x.
  it("leaves Hebrew letters in the order they stand on the page", () => {
    const svg = clean(
      page(
        '<text xml:space="preserve" transform="matrix(.15 0 0 .15 0 0)" font-size="20" font-family="TimesNewRomanPSMT"><tspan y="38" x="499.15626 509.29627 514.6363 523.0163 531.6563 536.99636">&#x05dd;&#x05d9;&#x05d3;&#x05dc;&#x05d9;&#x05d4;</tspan></text>',
      ),
    );
    const word = "\u05d4\u05d9\u05dc\u05d3\u05d9\u05dd";
    expect(svg).toContain(`>${[...word].reverse().join("")}</tspan>`);
    expect(svg).not.toContain(word);
  });

  // mutool gives the place a letter has in a line from left to right. In a
  // column a browser reads the same numbers as the middle of the top edge.
  it("puts the letters of a column where the PDF has them", () => {
    const line = (mode: string) =>
      clean(
        page(
          `<text xml:space="preserve" transform="matrix(1 0 -0 1 0 100)" font-size="20" font-family="MS Gothic"${mode}><tspan x="40" y="-62.4 -42.4">&#x7e26;&#x66f8;</tspan></text>`,
        ),
      );
    expect(line(' writing-mode="tb"')).toContain(
      'writing-mode="tb"><tspan x="50" y="-80 -60">縦書</tspan>',
    );
    // CONTROL: a line stays as it is.
    expect(line("")).toContain('<tspan x="40" y="-62.4 -42.4">縦書</tspan>');
  });
});

describe("a repeating pattern", () => {
  const bytes = (svg: string) => new TextEncoder().encode(svg);
  const raw = mutoolTiles(PROOF_TILES, { inForms: true });

  it("has every part of its tile, and nothing from outside its box", () => {
    const made = cleanPageSvg(raw, LIMIT);
    expect(tilesProblem(bytes(made.svg))).toBeNull();
    expect(unsafe(made.svg)).toEqual([]);
    expect([made.patterned, made.shapes]).toEqual([true, 2]);
    expect(cleanPageSvg(page(""), LIMIT).patterned).toBe(false);
  });

  it("CONTROL: the judge sees what mutool leaves out and lays wrongly", () => {
    const said = (svg: string) => tilesProblem(bytes(svg));
    const good = clean(raw);
    // A box less, one in another place, one too many.
    const [box] = /<path d="M10 10h10v10h-10z" fill="#ff0000"\/>\n/.exec(good)!;
    expect(said(good.replace(box, ""))).toMatch(/^pattern 1 is none at 10.5/);
    expect(said(good.replace("M2 12h5", "M2 11h5"))).toMatch(/^pattern 2/);
    // Without the form nothing says where the tile's box was.
    expect(said(clean(mutoolTiles(PROOF_TILES, { inForms: false })))).toMatch(
      /is #00ff00 at .* and not none$/,
    );
  });

  it("that mutool lays nowhere paints nothing, and costs no page", () => {
    const empty = raw.replace(/<use [^>]*>\n?/g, "");
    expect(empty).not.toContain("<use");
    expect(clean(empty).match(/<pattern [^>]*>\n<\/pattern>/g)).toHaveLength(2);
  });

  // Thousandths of a tile's own unit are too coarse where a unit is an inch or
  // more, and too fine to need where it is a hundredth of a point.
  it("is written in points of the page, whatever its own unit is", () => {
    const written = (unit: number) => {
      const own = (n: number) => n / unit;
      const raw = mutoolTiles(
        [
          {
            box: [0, 0, own(20), own(20)],
            step: own(20),
            matrix: [unit, 0, 0, unit, 0, 0],
            boxes: [
              {
                at: [own(1.234), own(2), own(5.678), own(5)],
                fill: "#ff0000",
              },
            ],
            area: [10, 10, 180, 180],
          },
        ],
        { inForms: true },
      );
      const svg = clean(raw);
      // The thinnest line there is.
      const thin = clean(
        raw.replace(
          'fill="#ff0000"',
          'fill="none" stroke="#ff0000" stroke-width="0"',
        ),
      );
      const [width, height] = /<pattern [^>]* width="([^"]*)" height="([^"]*)"/
        .exec(svg)!
        .slice(1);
      expect(height).toBe(width);
      const [a] = /patternTransform="matrix\(([^ ]*)/.exec(svg)!.slice(1);
      const [x, w] = /<path d="M(\S+) \S+?h(\S+?)v/.exec(svg)!.slice(1);
      const line = / stroke-width="([^"]*)"/.exec(thin)![1];
      return [width, x, w, line].map((n) => Number(n) * Number(a));
    };
    for (const unit of [0.01, 1, 100, 5000]) {
      const [width, x, w, line] = written(unit);
      expect(line, `${unit}`).toBeCloseTo(0.25, 2);
      expect(width, `${unit}`).toBeCloseTo(20, 2);
      expect(x, `${unit}`).toBeCloseTo(1.234, 2);
      expect(w, `${unit}`).toBeCloseTo(5.678, 2);
    }
  });

  // A tile whose box is far larger than its step reaches into the cell from
  // very many places: such a page is refused and not written.
  it("is not laid more often than a page has room for", () => {
    const [first] = PROOF_TILES;
    // Its own few copies, and in the drawing and the clip a million more.
    const wide = mutoolTiles([first!], { inForms: true }).replaceAll(
      "M-10 -10H",
      "M-1000000 -1000000V1000000H1000000V-1000000H",
    );
    expect(wide.split("1000000V1000000H")).toHaveLength(3);
    expect(why(wide)).toBe("too_large");
  });
});

describe("letters as text with an outline", () => {
  const letter = (text: string, fill: string, x: string) =>
    `<text fill="${fill}" xml:space="preserve" transform="matrix(2 0 0 2 0 0)" font-size="10" font-family="A"><tspan y="40" x="${x}">${text}</tspan></text>`;
  const glyph = (x: number, paint: string) =>
    `<use data-text="x" xlink:href="#f" transform="matrix(20,0,0,-20,${x},80)" ${paint}/>`;
  const line = (colour: string) =>
    `stroke-width=".1" stroke-linecap="round" stroke-linejoin="round" fill="none" stroke="${colour}"`;
  const made = (text: string, shapes: string) =>
    cleanPageSvg(
      page(text),
      LIMIT,
      undefined,
      new LetterPaints(
        page(`<defs><path id="f" d="M0 0H1V1Z"/></defs>${shapes}`),
      ),
    )
      .svg.match(/<text[^>]*>/g)!
      .map((tag) => / font-size.*/.exec(tag)![0]);

  // mutool writes the word twice, filled both times: until 2026-12-27 a yellow
  // word with a red edge came out red.
  it("are one text with a fill and a line", () => {
    const both = ["fill", "line"].map((kind) =>
      [20, 40]
        .map((x) =>
          glyph(x, kind === "fill" ? 'fill="#ffff00"' : line("#ff0000")),
        )
        .join(""),
    );
    // The second letter has no outline of its own, as a space has not.
    expect(
      made(
        letter("A B", "#ffff00", "10 15 20") +
          letter("A B", "#ff0000", "10 15 20"),
        both.join(""),
      ),
    ).toEqual([
      ' font-size="10" fill="#ffff00" stroke="#ff0000" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">',
    ]);
  });

  it("have no fill when they are only a line", () => {
    expect(
      made(letter("A", "#ff0000", "10"), glyph(20, line("#ff0000"))),
    ).toEqual([
      ' font-size="10" fill="none" stroke="#ff0000" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">',
    ]);
  });

  it("are found where the two drawings round a place differently", () => {
    expect(
      made(letter("A", "#ff0000", "10.01"), glyph(19.98, line("#ff0000"))),
    ).toEqual([expect.stringContaining('fill="none" stroke="#ff0000"')]);
  });

  // `Tz` makes letters narrow: until 2026-12-27 the whole page was refused.
  it("keep their line when they are narrower than they are high", () => {
    const narrow = (tag: string) =>
      tag
        .replace("matrix(2 0 0 2 0 0)", "matrix(1 0 0 2 0 0)")
        .replace("matrix(20,0,0,-20,", "matrix(10,0,0,-20,");
    expect(
      made(
        narrow(letter("A", "#ff0000", "20")),
        narrow(glyph(20, line("#ff0000"))),
      ),
    ).toEqual([
      ' font-size="10" fill="none" stroke="#ff0000" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">',
    ]);
  });

  const lost = (text: string, shapes: string) =>
    cleanPageSvg(page(text), LIMIT, undefined, new LetterPaints(page(shapes)))
      .outlinesLost;

  it("that are not in the second drawing are said to be lost", () => {
    const known = letter("A", "#ff0000", "10");
    const paint = glyph(20, line("#ff0000"));
    expect(lost(known, paint)).toBe(false);
    expect(lost(known + letter("B", "#0000ff", "30"), paint)).toBe(true);
    // A letter with no line of its own has lost none.
    const filled = glyph(60, 'fill="#0000ff"');
    expect(lost(known + letter("B", "#0000ff", "30"), paint + filled)).toBe(
      false,
    );
    const flat = known.replace("(2 0 0 2 0 0)", "(2 0 0 0 0 80)");
    expect(lost(flat, paint)).toBe(true);
    // Flat letters show nothing, and a line on them has no width.
    expect(lost(known, paint.replace("20,0,0,-20", "20,0,0,0"))).toBe(true);
    // Nobody asks where no letter has a line.
    expect(lost(known, glyph(60, 'fill="#ff0000"'))).toBe(false);
    const ruled = '<path d="M0 0H9" fill="none" stroke="#0000ff"/>';
    expect(lost(known, glyph(60, 'fill="#ff0000"') + ruled)).toBe(false);
  });

  // Letters cut a colour gradient, and are drawn again with a line around them.
  it("are not taken for the same letters in a mask", () => {
    const mask = `<mask id="m">${letter("A", "#ffffff", "10")}</mask><g mask="url(#m)"><path d="M0 0H90V90H0Z" fill="#00ff00"/></g>`;
    const { svg, outlinesLost } = cleanPageSvg(
      page(mask + letter("A", "#ff0000", "10")),
      LIMIT,
      undefined,
      new LetterPaints(page(glyph(20, line("#ff0000")))),
    );
    expect(svg.match(/ fill="#ffffff">|stroke="[^"]*"/g)).toEqual([
      ' fill="#ffffff">',
      'stroke="#ff0000"',
    ]);
    expect(outlinesLost).toBe(false);
  });

  it("in a mask or a pattern's tile are said to be lost", () => {
    const outlined = glyph(20, line("#ff0000"));
    for (const name of ["mask", "defs"])
      expect(
        lost(
          letter("A", "#ff0000", "30"),
          `${glyph(60, 'fill="#ff0000"')}<${name}><g>${outlined}</g></${name}>`,
        ),
        name,
      ).toBe(true);
  });

  it("CONTROL: only the same letters, once, are one text", () => {
    const twoLines = [glyph(20, line("#ff0000")), glyph(20, line("#0000ff"))];
    expect(
      made(
        letter("A", "#ff0000", "10") + letter("A", "#0000ff", "10"),
        twoLines.join(""),
      ),
    ).toHaveLength(2);
    expect(
      made(
        letter("A", "#ffff00", "10") +
          letter("A", "#0000ff", "10").replace('"A"', '"B"'),
        glyph(20, 'fill="#ffff00"') + twoLines[1],
      ),
    ).toHaveLength(2);
  });

  it("CONTROL: a word written over another stays filled", () => {
    const filled = (colour: string) => glyph(20, `fill="${colour}"`);
    expect(
      made(
        letter("A", "#ffff00", "10") +
          letter("A", "#ff0000", "10") +
          letter("B", "#0000ff", "30"),
        filled("#ffff00") + filled("#ff0000") + glyph(60, line("#0000ff")),
      ),
    ).toEqual([
      ' font-size="10" fill="#ffff00">',
      ' font-size="10" fill="#ff0000">',
      ' font-size="10" fill="none" stroke="#0000ff" stroke-width="1" stroke-linecap="round" stroke-linejoin="round">',
    ]);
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

  // 1.21.1 writes the first name, which means nothing there; newer ones the
  // right one.
  it.each(["fill-rule", "clip-rule"])(
    "keeps the hole in an even-odd clip open (%s)",
    async (rule) => {
      const svg = clean(
        page(
          `<clipPath id="c"><path d="M10 10H90V90H10ZM30 30H70V70H30Z" ${rule}="evenodd"/></clipPath><g clip-path="url(#c)"><path d="M0 0H100V100H0Z" fill="#cc0000"/></g>`,
        ),
      );
      const { width, height, data } = await drawn(svg);
      const red = (x: number, y: number) =>
        data[
          (Math.floor(y * height) * width + Math.floor(x * width)) * 4 + 1
        ]! < 100;
      expect(red(0.2, 0.2)).toBe(true);
      expect(red(0.5, 0.5)).toBe(false);
      expect(red(0.05, 0.05)).toBe(false);
    },
  );
});

it("reads the names of the page's layers without ending there", () => {
  const root = readPageSvg(
    page('<g id="layer_1" data-name="a"b">\n<path d="M0 0"/></g>'),
  );
  expect(root.children[0]?.children[0]?.name).toBe("path");
});
