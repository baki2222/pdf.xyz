// @native-canvas
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as fontkit from "fontkit";
import type { FontkitFont, FontkitGlyph, FontkitRun } from "fontkit";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  decodePDFRawStream,
  type PDFPage,
} from "pdf-lib";
import {
  BENGALI_WORDS,
  HINDI,
  HINDI_WORDS,
  SEEN_WRONG,
} from "@/tests/indic-words";
import { readAsViewer } from "@/tests/pdf-viewer-read";
import { renderPdfPages, type RenderedPage } from "@/tests/pdf-render";
import {
  drawnGlyphIds,
  embeddedFontFiles,
  toUnicodeMap,
  useNodeFontSource,
} from "@/tests/unicode-fonts";
import { createFormFields } from "./create-forms";
import { DEFAULT_TEXT_STYLE } from "./editor/model";
import { exportEditedPdf } from "./editor-export";
import { mergePdfs } from "./engine";
import { flattenPdf } from "./flatten";
import { fontPack } from "./font-packs";
import { applyFormValues } from "./forms";
import { addHeaderFooter } from "./header-footer";
import { markdownToPdf } from "./markdown-to-pdf";
import { readNotoTtf } from "./noto-source";
import { addPageNumbers } from "./page-numbers";
import { signPdf } from "./signature";
import { textToPdf } from "./text-to-pdf";
import { embedDrawingFont } from "./unicode-font";
import { addWatermark } from "./watermark";

/**
 * Letters that join, as the saved file draws and spells them.
 *
 * The oracle is the font package itself, on a font no module of ours has
 * touched: the shaper's own glyphs, each at the shaper's own offset. What is
 * compared with it is read back out of the finished PDF.
 */

let restore: () => void;
beforeAll(() => {
  restore = useNodeFontSource();
});
afterAll(() => restore());

const FACES = [
  {
    name: "Bengali",
    face: fontPack("bengali"),
    words: BENGALI_WORDS,
    least: 40,
  },
  { name: "Hindi", face: fontPack("latin"), words: HINDI_WORDS, least: 12 },
] as const;

const { create } = fontkit as unknown as {
  create(bytes: Uint8Array): FontkitFont;
};

type Joined = FontkitGlyph & {
  parts: unknown[];
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
};
const isJoined = (glyph: FontkitGlyph): glyph is Joined => "parts" in glyph;

/**
 * A shaper that remembers nothing between words. fontkit keeps the first
 * characters each glyph stood for and shapes by them, so a font that has
 * already shaped other words is not a fair judge.
 */
function shaperOf(face: (typeof FACES)[number]["face"]) {
  const font = Object.assign(create(readNotoTtf(face)), {
    placesGlyphs: true,
    _glyphs: {},
  });
  return (word: string): FontkitRun => {
    font._glyphs = {};
    return font.layout(word);
  };
}

type Command = { command: string; args: number[] };
/** An outline's commands, moved to where it is drawn. */
const moved = (commands: readonly Command[], x: number, y: number) =>
  commands.map(
    ({ command, args }) =>
      command +
      args.map((v, i) => Math.round(v + (i % 2 === 0 ? x : y))).join(),
  );

/** Every outline of a run at the shaper's offsets, and how wide it is. */
function shaped(run: FontkitRun) {
  let pen = 0;
  const ink = run.glyphs.flatMap((glyph, i) => {
    const { xAdvance, xOffset, yOffset } = run.positions[i]!;
    const at = Math.round(pen + xOffset);
    pen += xAdvance;
    return moved(glyph.path.commands as Command[], at, Math.round(yOffset));
  });
  return { ink, width: Math.round(pen) };
}

/** The one embedded font of a saved PDF: outlines, /W and /ToUnicode. */
async function fontInFile(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const files = embeddedFontFiles(doc);
  expect(files).toHaveLength(1);
  const widths = new Map<number, number>();
  for (const [, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict)) continue;
    const w = object.lookup(PDFName.of("W"));
    if (!(w instanceof PDFArray)) continue;
    for (let i = 0; i < w.size(); i += 2) {
      const first = w.lookup(i, PDFNumber).asNumber();
      const list = w.lookup(i + 1, PDFArray);
      list
        .asArray()
        .forEach((n, k) => widths.set(first + k, (n as PDFNumber).asNumber()));
    }
  }
  return { font: create(files[0]!), widths, text: toUnicodeMap(doc) };
}

describe.each(FACES)("$name words in a saved PDF", ({ face, words, least }) => {
  it("every outline is where the shaper put it, as wide, and spelled as typed", async () => {
    const shape = shaperOf(face);
    const doc = await PDFDocument.create();
    const font = await embedDrawingFont(doc, [...words]);
    const page = doc.addPage([400, 400]);
    const shown = words.map((word) => {
      page.drawText(word, { x: 20, y: 200, size: 10, font });
      return drawnGlyphIds(`${font.encodeText(word).toString()} Tj`);
    });
    const file = await fontInFile(await doc.save());
    let movedWords = 0;
    words.forEach((word, i) => {
      const want = shaped(shape(word));
      let pen = 0;
      const ink = shown[i]!.flatMap((id) => {
        const at = pen;
        pen += file.widths.get(id)!;
        const { commands } = file.font.getGlyph(id).path;
        return moved(commands as Command[], at, 0);
      });
      expect(ink, word).toEqual(want.ink);
      expect(Math.round(pen), word).toBe(want.width);
      // What wrapping, centring and right alignment ask.
      expect(font.widthOfTextAtSize(word, 1000), word).toBeCloseTo(pen, 6);
      expect(shown[i]!.map((id) => file.text.get(id)).join(""), word).toBe(
        word,
      );
      const { positions } = shape(word);
      if (positions.some((p) => p.xOffset !== 0 || p.yOffset !== 0))
        movedWords++;
    });
    // Health: a list the shaper never moves anything in would prove nothing.
    expect(words.length).toBeGreaterThan(200);
    expect(movedWords).toBeGreaterThan(least);
  }, 30_000);

  it("pdf.js gives every one of them back, with no space lost or added", async () => {
    const doc = await PDFDocument.create();
    const font = await embedDrawingFont(doc, [...words]);
    const lines: string[] = [];
    for (let i = 0; i < words.length; i += 4)
      lines.push(`Ab ${words.slice(i, i + 4).join(" ")}`);
    const page = doc.addPage([600, lines.length * 20 + 20]);
    lines.forEach((line, row) =>
      page.drawText(line, { x: 20, y: 20 + row * 20, size: 12, font }),
    );
    const { texts } = await readAsViewer(await doc.save());
    const read = texts
      .map((t) => t.str)
      .join(" ")
      .replace(/\s+/g, " ");
    for (const line of lines) expect(read).toContain(line);
  }, 30_000);
});

/* ------------------------------------------------------------------ */

/** A glyph's outline as an SVG path, whose y grows downward. */
const outlineOf = (glyph: FontkitGlyph) =>
  (
    glyph.path as unknown as {
      scale(x: number, y: number): { toSVG(): string };
    }
  )
    .scale(1, -1)
    .toSVG();

/** The words the shaper moves a part of by a distance the eye can see. */
function farMoved(face: (typeof FACES)[number]["face"], words: string[]) {
  const shape = shaperOf(face);
  return words.filter((word) =>
    shape(word).positions.some(
      (p) => Math.abs(p.xOffset) > 30 || Math.abs(p.yOffset) > 30,
    ),
  );
}

const SIZE = 30;
const LEFT = 20;

async function picture(
  rows: number,
  draw: (
    doc: PDFDocument,
    page: PDFPage,
    y: (row: number) => number,
  ) => Promise<void>,
): Promise<RenderedPage> {
  const doc = await PDFDocument.create();
  const height = rows * 50 + 20;
  const page = doc.addPage([400, height]);
  await draw(doc, page, (row) => height - 45 - row * 50);
  return (await renderPdfPages(await doc.save(), height * 2))[0]!;
}

/** Pixels that are ink in one picture and paper in the other, per ink pixel. */
function difference(a: RenderedPage, b: RenderedPage): number {
  expect([a.width, a.height]).toEqual([b.width, b.height]);
  let ink = 0;
  let off = 0;
  for (let i = 0; i < a.data.length; i += 4) {
    if (b.data[i]! < 64) ink++;
    if (Math.abs(a.data[i]! - b.data[i]!) > 160) off++;
  }
  // Two blank pages agree perfectly, and prove nothing.
  expect(ink).toBeGreaterThan(5000);
  return off / ink;
}

describe.each(FACES)("$name words as a picture", ({ face, words: all }) => {
  const words = farMoved(face, all).slice(0, 30);
  it("there are words to see", () => {
    expect(words.length).toBeGreaterThan(10);
  });

  /** The shaper's outlines filled as plain paths, with no font in the file. */
  const paths = (atOffsets: boolean, lead: string) => {
    const shape = shaperOf(face);
    return picture(words.length, async (_, page, y) => {
      words.forEach((word, row) => {
        let pen = 0;
        for (const part of [lead, word]) {
          const run = shape(part);
          run.glyphs.forEach((glyph, i) => {
            const { xAdvance, xOffset, yOffset } = run.positions[i]!;
            const [dx, dy] = atOffsets ? [xOffset, yOffset] : [0, 0];
            const outline = outlineOf(glyph);
            if (outline)
              page.drawSvgPath(outline, {
                x: LEFT + ((pen + dx) * SIZE) / 1000,
                y: y(row) + (dy * SIZE) / 1000,
                scale: SIZE / 1000,
                color: { type: "RGB", red: 0, green: 0, blue: 0 } as never,
              });
            pen += xAdvance;
          });
        }
      });
    });
  };

  it.each(["", "Name: "])(
    "after %j they look like the shaper's outlines, drawn one by one",
    async (lead) => {
      const ours = await picture(words.length, async (doc, page, y) => {
        const font = await embedDrawingFont(doc, [...words]);
        words.forEach((word, row) =>
          page.drawText(lead + word, { x: LEFT, y: y(row), size: SIZE, font }),
        );
      });
      expect(difference(ours, await paths(true, lead))).toBeLessThan(0.005);
      // Control: with the offsets left out, as shipped until 2026-12-23.
      expect(difference(ours, await paths(false, lead))).toBeGreaterThan(0.02);
    },
    60_000,
  );
});

/* ------------------------------------------------------------------ */

const hindi = String.fromCodePoint(0x939, 0x93f, 0x928, 0x94d, 0x926, 0x940);
/** What a person types into each tool, joined letters after Latin ones. */
const LINES = {
  Bengali: `Name: ${SEEN_WRONG.join(" ")}`,
  Hindi: `Name: ${hindi} ${HINDI.slice(0, 3).join(" ")}`,
};
let TYPED = LINES.Bengali;

async function blank(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage([600, 600]);
  return doc.save();
}

async function withField(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([600, 600]);
  const field = doc.getForm().createTextField("name");
  field.addToPage(page, { x: 20, y: 300, width: 500, height: 40 });
  return doc.save();
}

/** The page's own text, as pdf.js gives it to a reader who copies it. */
async function onPage(bytes: Uint8Array): Promise<string> {
  const { texts } = await readAsViewer(bytes);
  return texts.map((t) => t.str).join(" ");
}

/** The text of what is drawn for fields and comments, off the page itself. */
async function inAppearances(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes);
  const unicode = toUnicodeMap(doc);
  return doc.context
    .enumerateIndirectObjects()
    .flatMap(([, object]) =>
      object instanceof PDFRawStream &&
      object.dict.get(PDFName.of("Subtype")) === PDFName.of("Form")
        ? drawnGlyphIds(
            Buffer.from(decodePDFRawStream(object).decode()).toString("latin1"),
          ).map((id) => unicode.get(id) ?? "")
        : [],
    )
    .join("");
}

const box = () => ({
  page: 0,
  x: 40,
  y: 60,
  width: 480,
  text: TYPED,
  ...DEFAULT_TEXT_STYLE,
});
const note = () => ({
  ...box(),
  id: "n",
  kind: "note" as const,
  fill: "#fef08a",
});

const TOOLS: Record<
  string,
  { make: () => Promise<Uint8Array>; read?: typeof inAppearances }
> = {
  "Text to PDF": { make: () => textToPdf(TYPED) },
  "Markdown to PDF": { make: () => markdownToPdf(TYPED) },
  Watermark: {
    make: async () => addWatermark(await blank(), TYPED, { rotation: 0 }),
  },
  "Watermark, tilted": {
    make: async () => addWatermark(await blank(), TYPED, { rotation: 45 }),
  },
  "Header and footer": {
    make: async () =>
      addHeaderFooter(await blank(), { header: { center: TYPED } }),
  },
  "Page numbers": {
    make: async () => addPageNumbers(await blank(), { format: `${TYPED} {n}` }),
  },
  "Merge, contents page": {
    make: async () =>
      mergePdfs([await blank(), await blank()], {
        contentsPage: [TYPED, "Second"],
      }),
  },
  "Merge, file name on each page": {
    make: async () => mergePdfs([await blank()], { fileNames: [TYPED] }),
  },
  "Sign, typed": {
    make: async () =>
      signPdf(
        await blank(),
        { kind: "typed", text: TYPED, style: "print" },
        { pageIndex: 0, position: "middle-center", width: 400 },
      ),
  },
  "Edit PDF, new text": {
    make: async () =>
      (
        await exportEditedPdf(await blank(), [
          { ...box(), id: "t", kind: "text" },
        ])
      ).bytes,
  },
  "Edit PDF, note": {
    make: async () => (await exportEditedPdf(await blank(), [note()])).bytes,
  },
  "Edit PDF, note saved as a comment": {
    make: async () =>
      (
        await exportEditedPdf(await blank(), [note()], undefined, {
          markups: "comments",
        })
      ).bytes,
    read: inAppearances,
  },
  // A new field refuses these letters; a filled one that is resized does not.
  "Create Forms, a filled field in a new box": {
    make: async () => {
      const { bytes } = await applyFormValues(await withField(), {
        name: TYPED,
      });
      const move = { page: 1, x: 20, y: 200, width: 540, height: 60 };
      return (await createFormFields(bytes, [], [{ name: "name", move }]))
        .bytes;
    },
    read: inAppearances,
  },
  "Fill Forms": {
    make: async () =>
      (await applyFormValues(await withField(), { name: TYPED })).bytes,
    read: inAppearances,
  },
  "Fill Forms, then Flatten": {
    make: async () =>
      (
        await flattenPdf(
          (await applyFormValues(await withField(), { name: TYPED })).bytes,
        )
      ).bytes,
  },
};

describe("what a reader copies out of each tool's file is what was typed", () => {
  it.each(
    Object.keys(TOOLS).flatMap((name) => [
      [name, "Bengali"] as const,
      [name, "Hindi"] as const,
    ]),
  )(
    "%s, %s",
    async (name, script) => {
      TYPED = LINES[script];
      const { make, read = onPage } = TOOLS[name]!;
      const copied = (await read(await make())).replace(/\s+/g, " ");
      expect(copied).toContain(TYPED);
    },
    30_000,
  );
});

describe("the joined glyphs themselves", () => {
  it("a character the font lacks still answers with .notdef, inside a joined word too", async () => {
    const doc = await PDFDocument.create();
    const font = await embedDrawingFont(doc, SEEN_WRONG);
    const shaper = (font as unknown as { embedder: { font: FontkitFont } })
      .embedder.font;
    // Two of them: .notdef is one glyph, named after the first, so the second
    // does not read back, and a letter that does not is joined.
    for (const missing of [0x1f600, 0x1f601]) {
      const { glyphs } = shaper.layout(
        SEEN_WRONG[0]! + String.fromCodePoint(missing),
      );
      expect(glyphs.some(isJoined)).toBe(true);
      expect(glyphs.at(-1)!.id).toBe(0);
    }
  });

  it("the font's box in the file holds the letters that stand outside the face's own", async () => {
    const doc = await PDFDocument.create();
    const words = [...BENGALI_WORDS];
    const font = await embedDrawingFont(doc, words);
    const shaper = (font as unknown as { embedder: { font: FontkitFont } })
      .embedder.font;
    const { xMax } = shaper.head;
    const page = doc.addPage();
    for (const word of words) page.drawText(word, { font });
    const saved = await PDFDocument.load(await doc.save());
    const boxes = saved.context
      .enumerateIndirectObjects()
      .flatMap(([, o]) => (o instanceof PDFDict ? [o] : []))
      .flatMap((o) => o.lookup(PDFName.of("FontBBox")) ?? [])
      .map((b) =>
        (b as PDFArray).asArray().map((n) => (n as PDFNumber).asNumber()),
      );
    expect(boxes).toHaveLength(1);
    const [left, bottom, right, top] = boxes[0]!;
    let wide = 0;
    for (const word of words)
      for (const glyph of shaper.layout(word).glyphs) {
        if (!isJoined(glyph) || glyph.parts.length === 0) continue;
        const { minX, minY, maxX, maxY } = glyph.bbox;
        if (maxX > xMax) wide++;
        expect(minX).toBeGreaterThanOrEqual(left!);
        expect(minY).toBeGreaterThanOrEqual(bottom!);
        expect(maxX).toBeLessThanOrEqual(right!);
        expect(maxY).toBeLessThanOrEqual(top!);
      }
    // Health: some letter is outside the face's own box.
    expect(wide).toBeGreaterThan(0);
  });
});
