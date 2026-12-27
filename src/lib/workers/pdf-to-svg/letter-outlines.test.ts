// @vitest-environment node
// @native-canvas
/**
 * The line around a letter is as wide on the page as in the PDF, in both kinds
 * of letters. Every page here is a recording: mutool's two drawings of a small
 * PDF, and poppler's picture of it (`fixtures/pdf-to-svg/README.md`).
 */
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import recordings from "@/tests/fixtures/pdf-to-svg/outlined-letters.json";
import {
  hasOutlinedLetters,
  LetterPaints,
  LetterScales,
} from "./letter-outlines";
import { cleanPageSvg } from "./page-svg";
import { matrixOf, numbersOf, sizeOf } from "./shape";
import { PageRefusedError } from "./scan";

type Name = keyof typeof recordings;
const LIMIT = 1 << 20;
const KINDS = ["shapes", "text"] as const;
type Kind = (typeof KINDS)[number];

const cleaned = (
  kind: Kind,
  shapes: string,
  text: string,
  letters = kind === "shapes"
    ? new LetterScales(text)
    : new LetterPaints(shapes),
) => cleanPageSvg(kind === "shapes" ? shapes : text, LIMIT, undefined, letters);
const made = (kind: Kind, name: Name) =>
  cleaned(kind, recordings[name].shapes, recordings[name].text);

/** The lines of a delivered page's letters, in points of the page. */
function linesOf(svg: string) {
  return [...svg.matchAll(/<(path|text)\b([^>]*)>/g)].flatMap(([, , attrs]) => {
    const get = (name: string) =>
      new RegExp(` ${name}="([^"]*)"`).exec(attrs!)?.[1];
    // The plain box beside the letters, there to see that it stays right.
    const colour = get("stroke");
    if (!colour) return [];
    const size = sizeOf(matrixOf(get("transform")?.replace(/ /g, ",")));
    const on = (value: string | undefined) =>
      numbersOf(value ?? "").map((n) => Number((n * size).toFixed(2)));
    return [
      {
        colour,
        width: on(get("stroke-width"))[0],
        dash: on(get("stroke-dasharray")),
        offset: on(get("stroke-dashoffset"))[0] ?? 0,
      },
    ];
  });
}

describe.each(KINDS)("the line of a letter, letters as %s", (kind) => {
  // 1.21.1 writes the line as if the page had not been made larger or smaller.
  it.each<Name>([
    "s1",
    "s2",
    "s024",
    "s10",
    "tm2",
    "user2",
    "wide",
    "tz",
    "turned",
    "slant",
    "fillstroke",
    "mixed",
  ])("is two points wide on the page (%s)", (name) => {
    const lines = linesOf(made(kind, name).svg);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.map((line) => line.width)).toEqual(lines.map(() => 2));
  });

  it("is one with the fill it was drawn on, and only as text", () => {
    const { svg } = made(kind, "fillstroke");
    expect(svg.match(/ (fill|stroke)="[^"]*"/g)!.join("")).toBe(
      kind === "text"
        ? ' fill="#ffff00" stroke="#ff0000"'
        : ' fill="#ffff00"'.repeat(2) +
            ' fill="none" stroke="#ff0000"'.repeat(2),
    );
  });

  it("follows its page where the same letter stands in one place twice", () => {
    expect(
      linesOf(made(kind, "twice-same-place").svg).map((l) => [
        l.colour,
        l.width,
      ]),
    ).toEqual([
      ["#ff0000", 2],
      ["#0000ff", 1],
    ]);
  });

  it("has its dashes and where they start", () => {
    const [letter, box] = linesOf(made(kind, "dash").svg);
    expect(letter).toEqual({
      colour: "#ff00ff",
      width: 2,
      dash: [6, 4],
      offset: 2,
    });
    expect(box).toEqual({ ...letter, colour: "#0000ff" });
  });

  it("is the thinnest one where the PDF gives no width", () => {
    expect(linesOf(made(kind, "hair").svg)).toMatchObject([{ width: 0.25 }]);
  });

  it("is told from letters cut out and from letters without one", () => {
    const widths: Record<string, number[]> = {};
    for (const { colour, width } of linesOf(made(kind, "proof-page").svg))
      (widths[colour] ??= []).push(width!);
    const each = (n: number, width: number) =>
      Array.from({ length: kind === "text" ? 1 : n }, () => width);
    expect(widths).toEqual({
      "#000000": each(3, 1),
      "#00ffff": each(4, 2),
      "#ff00ff": each(4, 2),
      "#ff0000": each(4, 3),
      "#0000ff": each(4, 1),
    });
  });

  // Whether the page or the letters were stretched is not in the drawings, and
  // a line looks different then.
  it("names a page with much stretched letters, and no other", () => {
    const named = (Object.keys(recordings) as Name[]).filter(
      (name) => made(kind, name).outlinesUnsure,
    );
    expect(named.sort()).toEqual(["proof-page", "tz", "wide"]);
  });
});

describe("a letter whose place on the page is not known", () => {
  const { shapes, text } = recordings.mixed;
  const unsure = (other: string | null) =>
    cleaned(
      "shapes",
      shapes,
      text,
      other === null ? (null as never) : new LetterScales(other),
    ).outlinesUnsure;

  it("is said to be unsure", () => {
    expect(unsure(text)).toBe(false);
    for (const [what, other] of [
      ["no second drawing", null],
      ["a letter is missing", text.replace(/<text fill="#00ffff".*\n/, "")],
      ["it has another colour", text.replace("#00ffff", "#00fffe")],
      ["it stands elsewhere", text.replace('x="10"', 'x="11"')],
      ["it has another size", text.replace('font-size="20"', 'font-size="21"')],
    ] as const) {
      expect(other, what).not.toBe(text);
      expect(unsure(other), what).toBe(true);
    }
  });

  it("is not a space, which shows nothing", () => {
    const space = shapes.replace(/(id="font_0_35" d=")[^"]*/, "$1");
    expect(
      cleaned("shapes", space, text.replace(/<text fill="#00ffff".*\n/, ""))
        .outlinesUnsure,
    ).toBe(false);
  });

  it("is unsure in a mask, whose letters are not asked for", () => {
    const { shapes: page, text: words } = recordings["proof-page"];
    const plain = page.replace(/<use data-text="[Slim]".*#00ffff.*\n/g, "");
    expect(cleaned("shapes", plain, words).outlinesUnsure).toBe(false);
    const inMask = plain.replace(
      /(120,60\)" )fill="#ffffff"/,
      '$1fill="none" stroke="#ffffff" stroke-width=".1"',
    );
    expect(inMask).not.toBe(plain);
    expect(cleaned("shapes", inMask, words).outlinesUnsure).toBe(true);
    // One in the mask is not the page's letter of that colour in that place.
    const white = (page: string) =>
      page
        .replaceAll('stroke="#000000"', 'stroke="#ffffff"')
        .replace("</g>\n<text ", '</g>\n<text fill="#ffffff" ');
    expect(white(words)).not.toBe(words);
    const { svg, outlinesUnsure } = cleaned(
      "shapes",
      white(plain),
      white(words),
    );
    expect(svg).toContain('stroke="#ffffff" stroke-width="1"');
    expect(outlinesUnsure).toBe(false);
  });

  it("is unsure in a letter that is a drawing with letters", () => {
    const [head] = shapes.split("<use ");
    const drawn = (id: string, paint: string) =>
      `<use xlink:href="#${id}" transform="matrix(1,0,0,1,0,0)" ${paint}/>`;
    const page = (inner: string) =>
      `${head!.replace("</defs>", `<g id="t">${drawn("font_0_34", inner)}</g>\n</defs>`)}${drawn("t", 'fill="#000000"')}\n${drawn("font_0_34", 'fill="#ff0000"')}\n</svg>\n`;
    // Another letter, in its colour and in its place, says nothing of it.
    const words = `${text.split("<text ")[0]!}<text font-size="1"><tspan x="0" y="0">x</tspan></text>\n<text fill="#ff0000" font-size="1"><tspan x="0" y="0">A</tspan></text>\n</svg>\n`;
    const line = 'fill="none" stroke="#ff0000" stroke-width="1"';
    expect(cleaned("shapes", page(line), words).outlinesUnsure).toBe(true);
    expect(
      cleaned("shapes", page('fill="#ff0000"'), words).outlinesUnsure,
    ).toBe(false);
  });

  it("is not looked for in what only stands in the same place", () => {
    const black = (page: string) => page.replaceAll("#ff00ff", "#000000");
    const defs = '<defs>\n<mask x="20" y="60"/>\n</defs>\n<text ';
    expect(
      cleaned("shapes", black(shapes), black(text).replace("<text ", defs))
        .outlinesUnsure,
    ).toBe(false);
  });
});

describe("letters in one place", () => {
  /** A letter's painting by the look of it in one of the drawings. */
  const lineAt = (page: string, start: string) => {
    const line = page.split("\n").find((one) => one.startsWith(start));
    expect(line, start).toBeDefined();
    return line!;
  };
  const colours = (svg: string) =>
    [...svg.matchAll(/<(?:path|text)\b[^>]*>/g)].map(
      ([tag]) =>
        `${/ fill="([^"]*)"/.exec(tag)?.[1] ?? "black"} ${/ stroke="([^"]*)"/.exec(tag)?.[1] ?? "none"}`,
    );

  // A word drawn twice, a hair apart, to make it bolder.
  it.each(KINDS)("are each found when they stand a hair apart (%s)", (kind) => {
    const { shapes, text } = recordings.s2;
    const again = (page: string, start: string, from: string, to: string) => {
      const line = lineAt(page, start);
      const moved = line.replace(from, to);
      expect(moved).not.toBe(line);
      return page.replace(line, `${line}\n${moved}`);
    };
    const { svg, outlinesUnsure } = cleaned(
      kind,
      again(shapes, '<use data-text="T"', ",20,100)", ",20.07,100)"),
      again(text, "<text ", 'x="10 ', 'x="10.035 '),
    );
    expect(linesOf(svg).filter((l) => l.colour === "#ff00ff")).toHaveLength(
      kind === "shapes" ? 3 : 2,
    );
    expect(linesOf(svg).map((l) => l.width)).toEqual(linesOf(svg).map(() => 2));
    expect(outlinesUnsure).toBe(false);
  });

  it.each(KINDS)("are not mistaken for one nobody sees (%s)", (kind) => {
    const { shapes, text } = recordings["twice-same-place"];
    const under = (opacity: string, page: string, start: string) => {
      const line = lineAt(page, start);
      return page
        .replace(line, `<g opacity="${opacity}">\n${line}\n</g>`)
        .replaceAll("#0000ff", kind === "shapes" ? "#ff0000" : "#0000ff");
    };
    const lines = (opacity: string) =>
      linesOf(
        cleaned(
          kind,
          under(opacity, shapes, "<use "),
          under(opacity, text, "<text "),
        ).svg,
      ).map((l) => `${l.colour} ${l.width}`);
    const second = kind === "shapes" ? "#ff0000 1" : "#0000ff 1";
    expect(lines("0")).toEqual([second]);
    // Control: half see-through is seen.
    expect(lines(".5")).toEqual(["#ff0000 2", second]);
  });

  it("are not mistaken for a space", () => {
    const { shapes, text } = recordings["twice-same-place"];
    // The first is a space with a line, the second a plain letter.
    const page = shapes.replace(
      lineAt(shapes, '<use data-text="T"').replace("#ff0000", "#0000ff"),
      '<use data-text="T" xlink:href="#font_0_53" transform="matrix(40,0,0,-40,20,100)" fill="#0000ff"/>',
    );
    expect(page).not.toBe(shapes);
    const words = text.replace(">T<", "> <");
    expect(words).not.toBe(text);
    expect(colours(cleaned("text", page, words).svg)).toEqual(["#0000ff none"]);
  });
});

it("a letter that is a drawing keeps the lines the drawing has itself", () => {
  // A Type 3 letter as 1.21.1 writes one: its paths in thousandths.
  const { shapes, text } = recordings.s2;
  const drawing =
    '<g id="font_0_53">\n<path transform="matrix(.001,0,0,.001,0,0)" stroke-width="25" fill="none" stroke="#00ff00" d="M0 0H500V500"/>\n</g>';
  const page = shapes.replace(/<path id="font_0_53".*/, drawing);
  expect(page).not.toBe(shapes);
  const lines = linesOf(cleaned("shapes", page, text).svg);
  expect(lines[0]).toMatchObject({ colour: "#00ff00", width: 1 });
  expect(lines[1]).toMatchObject({ colour: "#ff00ff", width: 2 });
});

describe("the second drawing", () => {
  it("is asked for where a letter has a line, not for any other line", () => {
    for (const [name, { shapes, text }] of Object.entries(recordings)) {
      expect(hasOutlinedLetters(shapes), name).toBe(true);
      expect(hasOutlinedLetters(text), name).toBe(false);
      expect(
        hasOutlinedLetters(shapes.replace(/<use .* stroke="#.*\n/g, "")),
        name,
      ).toBe(false);
    }
  });

  it("is given up when it has too many letters", () => {
    const many = recordings.s1.text.replace(
      'x="20',
      `x="${"1 ".repeat(400_001)}20`,
    );
    expect(() => new LetterScales(many)).toThrow(PageRefusedError);
  });
});

/* ------------------------------ drawn ------------------------------ */

interface Skia {
  createCanvas(
    width: number,
    height: number,
  ): { getContext(kind: "2d"): CanvasRenderingContext2D };
  loadImage(file: Buffer): Promise<{ width: number; height: number }>;
}
const here = createRequire(path.join(process.cwd(), "package.json"));
const skia = createRequire(here.resolve("pdfjs-dist/package.json"))(
  "@napi-rs/canvas",
) as Skia;

/** How much is painted, whatever the colour. */
async function inkOf(file: Buffer): Promise<number> {
  const picture = await skia.loadImage(file);
  const ctx = skia.createCanvas(267, 267).getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, 267, 267);
  ctx.drawImage(picture as unknown as CanvasImageSource, 0, 0, 267, 267);
  const { data } = ctx.getImageData(0, 0, 267, 267);
  let ink = 0;
  for (let i = 0; i < data.length; i += 4)
    ink += 255 - Math.min(data[i]!, data[i + 1]!, data[i + 2]!);
  return ink / 255;
}

describe("letters as shapes, beside poppler's picture of the page", () => {
  // Without `user2`, whose size poppler does not read, `wide`, whose page is
  // stretched, and `hair`: a line of no width is one pixel there.
  it.each<Name>([
    "s1",
    "s2",
    "s024",
    "s10",
    "tm2",
    "tz",
    "turned",
    "slant",
    "mixed",
    "fillstroke",
    "dash",
    "twice-same-place",
  ])("%s has as much ink", async (name) => {
    const ours = await inkOf(Buffer.from(made("shapes", name).svg));
    const its = await inkOf(Buffer.from(recordings[name].page, "base64"));
    expect(its).toBeGreaterThan(100);
    expect(Math.abs(ours / its - 1), `${ours} beside ${its}`).toBeLessThan(0.1);
  });
});
