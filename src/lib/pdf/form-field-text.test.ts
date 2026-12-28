// @native-canvas
import {
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFStream,
  TextAlignment,
  decodePDFRawStream,
  degrees,
  type PDFTextField,
} from "pdf-lib";
import * as fontkit from "fontkit";
import { describe, expect, it } from "vitest";
import { renderPdfPages, type RenderedPage } from "@/tests/pdf-render";
import { MULTILINE_AUTO_SIZE } from "./auto-text";
import { embedFieldFaces, letterClusters } from "./form-field-text";
import { applyFormValues } from "./forms";
import { fontPack } from "./font-packs";
import { readNotoTtf } from "./noto-source";
import { embedDrawingFont } from "./unicode-font";

/**
 * Audit fill-forms#6, second half (2026-12-23): one field that mixes the
 * scripts of two downloaded fonts, marks where the shaper puts them, lines
 * that break where the script breaks. Every check reads the SAVED file: its
 * appearance stream's operators, or pdf.js's picture of it.
 *
 * What the letters LOOK like is compared with the browser's own drawing of
 * the same words in e2e/fill-forms-mixed-text.spec.ts.
 */

const PAGE = { width: 460, height: 400 };
const BOX = { x: 30, y: 200, width: 400, height: 60 };
const RENDER = { standardFonts: true } as const;
const MIXED = "রহিম 王小明";

type Make = (field: PDFTextField) => void;

/** A form of one text field called "f", sizing its own text unless told. */
async function textForm(
  make: Make = () => undefined,
  { size = 0, box = {} as Partial<typeof BOX & { rotate: number }> } = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([PAGE.width, PAGE.height]);
  const field = doc.getForm().createTextField("f");
  make(field);
  const { rotate, ...at } = { ...BOX, ...box };
  field.addToPage(page, {
    ...at,
    borderWidth: 0,
    ...(rotate ? { rotate: degrees(rotate) } : {}),
  });
  await doc.save();
  // pdf-lib writes the size it chose for the EMPTY field into the /DA.
  field.acroField.setDefaultAppearance(`/Helv ${size} Tf 0 g`);
  return doc.save({ updateFieldAppearances: false });
}

async function fill(form: Uint8Array, value: string | string[]) {
  const { bytes, outcomes } = await applyFormValues(form, { f: value });
  expect(outcomes, JSON.stringify(outcomes)).toEqual([
    expect.objectContaining({ name: "f", status: "applied" }),
  ]);
  return bytes;
}

/** One string a stream shows: its face, size, start and width in points. */
interface Shown {
  face: string;
  size: number;
  x: number;
  y: number;
  width: number;
  glyphs: number;
  /** Each glyph's id in the embedded face, and where its origin lands. */
  at: { id: string; x: number; y: number }[];
}

/**
 * Read field "f"'s first appearance the way a reader would: pen, widths from
 * the font's own /W, TJ adjustments and all.
 */
async function readBack(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const field = doc.getForm().getField("f");
  const widget = field.acroField.getWidgets()[0]!;
  const normal = widget.getAppearances()!.normal as PDFRawStream;
  const ops = new TextDecoder().decode(decodePDFRawStream(normal).decode());
  const fonts = (normal as PDFStream).dict
    .lookup(PDFName.of("Resources"), PDFDict)
    .lookup(PDFName.of("Font"), PDFDict);
  const widthsOf = (name: string) => {
    const w = fonts
      .lookup(PDFName.of(name), PDFDict)
      .lookup(PDFName.of("DescendantFonts"), PDFArray)
      .lookup(0, PDFDict)
      .lookup(PDFName.of("W"), PDFArray);
    const out = new Map<number, number>();
    for (let i = 0; i + 1 < w.size(); i += 2) {
      const first = Number(w.get(i).toString());
      const run = w.lookup(i + 1, PDFArray);
      run.asArray().forEach((n, k) => out.set(first + k, Number(n.toString())));
    }
    return out;
  };
  const shown: Shown[] = [];
  let pen = { x: 0, y: 0 };
  let face = "";
  let size = 0;
  let rise = 0;
  const TOKEN =
    /(\S+)\s+Ts\b|(\S+)\s+(\S+)\s+Tm\b|\/(\S+)\s+(\S+)\s+Tf\b|\[([^\]]*)\]\s*TJ|<([0-9A-Fa-f]*)>\s*Tj/g;
  for (const m of ops.matchAll(TOKEN)) {
    if (m[1] !== undefined) rise = Number(m[1]);
    else if (m[2] !== undefined) pen = { x: Number(m[2]), y: Number(m[3]) };
    else if (m[4] !== undefined) {
      face = m[4];
      size = Number(m[5]);
    } else {
      const widths = widthsOf(face);
      const parts = (m[6] ?? `<${m[7]}>`).match(/<[^>]*>|-?[\d.]+/g) ?? [];
      const start = pen.x;
      const at: Shown["at"] = [];
      for (const part of parts) {
        if (!part.startsWith("<")) pen.x -= (Number(part) / 1000) * size;
        else
          for (const code of part.slice(1, -1).match(/.{4}/g) ?? []) {
            at.push({ id: code, x: pen.x, y: pen.y + rise });
            pen.x += ((widths.get(parseInt(code, 16)) ?? 0) / 1000) * size;
          }
      }
      shown.push({
        face,
        size,
        x: start,
        y: pen.y,
        width: pen.x - start,
        glyphs: at.length,
        at,
      });
    }
  }
  return {
    ops,
    shown,
    doc,
    field,
    faces: fonts.keys().map((k) => fonts.lookup(k, PDFDict)),
  };
}

/** The dark pixels' bounding box in page points, or null for no ink. */
function inkBox(page: RenderedPage) {
  const scale = page.width / PAGE.width;
  let [left, right, top, bottom] = [Infinity, -1, Infinity, -1];
  for (let y = 0; y < page.height; y += 1)
    for (let x = 0; x < page.width; x += 1) {
      const i = (y * page.width + x) * 4;
      if (page.data[i]! > 128) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  if (right < 0) return null;
  return {
    left: left / scale,
    right: (right + 1) / scale,
    top: PAGE.height - top / scale,
    bottom: PAGE.height - (bottom + 1) / scale,
  };
}
const inkOf = async (bytes: Uint8Array) =>
  inkBox((await renderPdfPages(bytes, PAGE.width * 3, RENDER))[0]!)!;

interface Shaper {
  unitsPerEm: number;
  layout(text: string): {
    glyphs: { id: number; bbox: { minY: number } }[];
    positions: { xAdvance: number; xOffset: number; yOffset: number }[];
  };
}
const shaperFor = (id: "bengali") =>
  Object.assign(
    (fontkit as unknown as { create(b: Uint8Array): Shaper }).create(
      readNotoTtf(fontPack(id)),
    ),
    { placesGlyphs: true },
  );

describe("the shaper (patches/fontkit@2.0.4.patch)", () => {
  /**
   * The glyphs Chromium's own shaper (HarfBuzz) picks for these, checked by
   * pixel on 2026-12-23 over 2,528 Bengali and 2,651 Devanagari strings: with
   * the patch 0 of them drew differently, without it 149 Bengali ones did.
   * One word per fault, so an install without the patch says which.
   */
  const WANT: Record<string, string[]> = {
    // Mark filtering sets.
    টি: ["365@0,0", "38@0,0", "332@-641,0"],
    // Two glyphs of context before the one that changes.
    ন্দ্র: ["349@0,0", "224@0,0", "324@-837,0", "288@-635,-30"],
    // A base joined with a mark keeps its marks.
    স্ক্র: ["251@0,0", "305@-793,-138", "320@-338,-134", "346@-200,0"],
    // A mark whose base is the second part of a split glyph.
    ল্ম্র: ["243@0,0", "273@0,0", "269@0,0", "279@-622,-191"],
    // The word-initial form of a vowel sign, inside a word.
    উপজেলা: ["17@0,0", "45@0,0", "66@0,0", "32@0,0", "52@0,0", "59@0,0"],
  };
  it("joins each word as HarfBuzz does", () => {
    const font = shaperFor("bengali");
    const got = Object.fromEntries(
      Object.keys(WANT).map((word) => {
        const { glyphs, positions } = font.layout(word);
        return [
          word,
          glyphs.map(
            (g, i) =>
              `${g.id}@${positions[i]!.xOffset},${positions[i]!.yOffset}`,
          ),
        ];
      }),
    );
    expect(got).toEqual(WANT);
  });

  /**
   * INVERTED 2026-12-23: only a field asked for these shapes, because only a
   * field drew the offsets they need. A joined letter is one glyph now, with
   * its parts in place, so a stamp and a field give the same word.
   */
  it("gives a tool that stamps text the same word as a form field", async () => {
    const words = ["সার্টিফিকেট", "পার্টি", "রবীন্দ্রনাথ"];
    type Drawn = Shaper["layout"] extends (text: string) => infer R ? R : never;
    const partsIn = (font: unknown, word: string) => {
      const shaper = (font as { embedder: { font: Shaper } }).embedder.font;
      const { glyphs, positions }: Drawn = shaper.layout(word);
      return {
        parts: glyphs.flatMap((g) => {
          const { parts } = g as { parts?: { glyph: { id: number } }[] };
          return parts ? parts.map((p) => p.glyph.id) : [g.id];
        }),
        advances: positions.map((p) => p.xAdvance),
      };
    };
    const stamping = await embedDrawingFont(await PDFDocument.create(), words);
    for (const beside of [[], ["王"]]) {
      const filling = await PDFDocument.create();
      const faces = await embedFieldFaces(filling, [...words, ...beside]);
      expect(faces).toHaveLength(1 + beside.length);
      const bengali = faces.find((f) => f.covers("প"))!;
      for (const word of words) {
        const stamped = partsIn(stamping, word);
        expect(partsIn(bengali.font, word), word).toEqual(stamped);
        // And it is the patched rules' word, not the package's old one. A
        // glyph with nothing to draw has no part.
        const { glyphs } = shaperFor("bengali").layout(word);
        expect(stamped.parts, word).toEqual(
          glyphs.filter((g) => Number.isFinite(g.bbox.minY)).map((g) => g.id),
        );
      }
    }
  });
});

describe("letterClusters", () => {
  it("keeps a letter, its marks and a whole conjunct together", () => {
    expect(letterClusters("ক্ষমা王é")).toEqual(["ক্ষ", "মা", "王", "é"]);
    expect(letterClusters("রবীন্দ্রনাথ")).toEqual([
      "র",
      "বী",
      "ন্দ্র",
      "না",
      "থ",
    ]);
    expect(letterClusters("हिन्दी")).toEqual(["हि", "न्दी"]);
    // The pieces older browsers give: cut after the virama.
    expect(letterClusters("", ["ক্", "ষ", "মা", "王"])).toEqual([
      "ক্ষ",
      "মা",
      "王",
    ]);
    expect(letterClusters("", ["ক্", " ", "ক"])).toEqual(["ক্", " ", "ক"]);
  });
});

describe("one field that mixes two downloaded fonts", () => {
  it("keeps the text as typed and embeds a face for each script", async () => {
    const bytes = await fill(await textForm(), MIXED);
    const { field, faces, shown, doc } = await readBack(bytes);
    expect((field as PDFTextField).getText()).toBe(MIXED);
    expect(faces).toHaveLength(2);
    for (const face of faces) {
      const file = face
        .lookup(PDFName.of("DescendantFonts"), PDFArray)
        .lookup(0, PDFDict)
        .lookup(PDFName.of("FontDescriptor"), PDFDict);
      const program =
        file.lookup(PDFName.of("FontFile2")) ??
        file.lookup(PDFName.of("FontFile3"));
      expect(program).toBeInstanceOf(PDFStream);
    }
    // Two runs, side by side with no gap and no overlap.
    expect(new Set(shown.map((s) => s.face)).size).toBe(2);
    const last = shown[shown.length - 1]!;
    expect(last.glyphs).toBe(3);
    const before = shown[shown.length - 2]!;
    expect(last.x).toBeCloseTo(before.x + before.width, 1);
    // A reader that redraws the field finds both faces in the form's /DR.
    const dr = doc
      .getForm()
      .acroForm.dict.lookup(PDFName.of("DR"), PDFDict)
      .lookup(PDFName.of("Font"), PDFDict);
    for (const { face } of shown) expect(dr.has(PDFName.of(face))).toBe(true);
  });

  /*
   * Until 2026-12-23 this read a `Ts` and a `TJ` for every moved part. The
   * parts of a joined letter are inside one glyph now; where they stand in it
   * is `cluster-glyphs.test.ts`'s subject, and this is where the glyphs do.
   */
  it("shows a joined word at the shaper's width, with no part moved by itself", async () => {
    const word = "স্ক্র";
    const size = 20;
    const { shown } = await readBack(
      await fill(await textForm(undefined, { size }), word),
    );
    const { positions } = shaperFor("bengali").layout(word);
    // Health: the shaper moves parts of this word both ways.
    expect(positions.some((p) => p.xOffset !== 0)).toBe(true);
    expect(positions.some((p) => p.yOffset !== 0)).toBe(true);
    const at = shown.flatMap((s) => s.at);
    expect(new Set(at.map((g) => g.y)).size).toBe(1);
    const width = positions.reduce((sum, p) => sum + p.xAdvance, 0);
    expect(shown.reduce((sum, s) => sum + s.width, 0)).toBeCloseTo(
      (width / 1000) * size,
      1,
    );
  });

  it("joins a Bengali word that stands after a Latin one", async () => {
    const word = "রবীন্দ্রনাথ";
    const alone = await readBack(await fill(await textForm(), word));
    const after = await readBack(await fill(await textForm(), `Md. ${word}`));
    const count = (s: Shown[]) => s.reduce((n, r) => n + r.glyphs, 0);
    // The same glyphs as by itself, plus the four of "Md. ".
    expect(count(after.shown)).toBe(count(alone.shown) + 4);
  });

  it.each([
    ["Arabic", "مرحبا"],
    ["Hebrew", "שלום"],
    ["Persian", "گچپژ"],
    ["Urdu", "ٹڈے"],
  ])("%s stays refused, alone and beside Bengali", async (_, text) => {
    for (const value of [text, `রহিম ${text}`, `রহিম 王 ${text}`]) {
      const { bytes, outcomes } = await applyFormValues(await textForm(), {
        f: value,
      });
      expect(outcomes[0]!.status).toBe("invalid");
      expect(outcomes[0]!.detail).toMatch(/Arabic|Hebrew/);
      const doc = await PDFDocument.load(bytes);
      expect(doc.getForm().getTextField("f").getText()).toBeUndefined();
    }
  });
});

describe("the field's own settings", () => {
  it("follows the alignment", async () => {
    const at = async (a: TextAlignment) =>
      inkOf(
        await fill(
          await textForm((f) => f.setAlignment(a), { size: 20 }),
          MIXED,
        ),
      );
    const [left, center, right] = [
      await at(TextAlignment.Left),
      await at(TextAlignment.Center),
      await at(TextAlignment.Right),
    ];
    const end = BOX.x + BOX.width;
    expect(left.left - BOX.x).toBeLessThan(4);
    expect(end - right.right).toBeLessThan(4);
    expect(Math.abs(center.left - BOX.x - (end - center.right))).toBeLessThan(
      4,
    );
    expect(center.left - BOX.x).toBeGreaterThan(50);
  });

  it("sizes its own text to the box and stays a field that does", async () => {
    const long = `${MIXED} `.repeat(6).trim();
    const short = await readBack(await fill(await textForm(), MIXED));
    const wide = await readBack(await fill(await textForm(), long));
    expect(short.shown[0]!.size).toBeGreaterThan(wide.shown[0]!.size);
    const end = wide.shown[wide.shown.length - 1]!;
    expect(end.x + end.width).toBeLessThanOrEqual(BOX.width);
    // Not smaller than it had to be: one point more would not have fitted.
    expect(((end.x + end.width) * (end.size + 1)) / end.size).toBeGreaterThan(
      BOX.width - 4,
    );
    const da = (wide.field as PDFTextField).acroField.getDefaultAppearance();
    expect(da).toMatch(/\s0 Tf/);
  });

  it("keeps an ordinary size in a box of several lines, whatever the alphabet", async () => {
    // Wave 14, forms-2: a two-word answer was drawn as tall as the box.
    const lines = (f: PDFTextField) => f.enableMultiline();
    const tall = { box: { y: 100, height: 150 } };
    const short = await readBack(
      await fill(await textForm(lines, tall), MIXED),
    );
    expect(short.shown.map((s) => s.size)).toEqual(
      short.shown.map(() => MULTILINE_AUTO_SIZE),
    );
    // Controls: a size the author chose, and an answer that needs less.
    const chosen = await readBack(
      await fill(await textForm(lines, { ...tall, size: 30 }), MIXED),
    );
    expect(chosen.shown[0]!.size).toBe(30);
    const long = await readBack(
      await fill(await textForm(lines, tall), `${MIXED} `.repeat(90).trim()),
    );
    expect(long.shown[0]!.size).toBeLessThan(MULTILINE_AUTO_SIZE);
  });

  it("puts one letter with its marks in each comb cell", async () => {
    const cells = 12;
    const form = await textForm((f) => {
      f.setMaxLength(cells);
      f.enableCombing();
    });
    const { shown } = await readBack(await fill(form, "ক্ষমা王小12"));
    expect(shown).toHaveLength(6);
    const cell = BOX.width / cells;
    shown.forEach((s, i) => {
      expect(s.x + s.width / 2).toBeCloseTo(cell * (i + 0.5), 0);
      expect(s.width).toBeLessThan(cell);
    });
  });

  it.each([
    ["high", "র্কী ঠী 王"],
    ["low", "কৃ মৃ 王"],
  ])(
    "moves %s letters into the box rather than cutting them",
    async (_, value) => {
      const size = 40;
      const roomy = await inkOf(
        await fill(
          await textForm(undefined, { size, box: { height: 120 } }),
          value,
        ),
      );
      const tall = roomy.top - roomy.bottom;
      // Two points for pdf-lib's own padding, one to spare.
      const height = tall + 3;
      const tight = await inkOf(
        await fill(await textForm(undefined, { size, box: { height } }), value),
      );
      expect(Math.abs(tight.top - tight.bottom - tall)).toBeLessThan(0.8);
    },
  );

  it("draws along a field that is turned", async () => {
    const form = await textForm(undefined, {
      size: 16,
      box: { rotate: 90, width: 40, height: 160, x: 200, y: 100 },
    });
    const ink = await inkOf(await fill(form, MIXED));
    expect(ink.top - ink.bottom).toBeGreaterThan(2 * (ink.right - ink.left));
  });
});

describe("several lines", () => {
  const HAN =
    "他是一位诗人、小说家和剧作家，也是第一位获得诺贝尔文学奖的亚洲人。他的作品被翻译成多种语言。";
  const multi: Make = (f) => f.enableMultiline();

  it("breaks Chinese at the edge of the box, in reading order", async () => {
    const value = `রবীন্দ্রনাথ ঠাকুর ${HAN}`;
    const { shown } = await readBack(
      await fill(await textForm(multi, { size: 12 }), value),
    );
    const rows = [...new Set(shown.map((s) => s.y))];
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows).toEqual([...rows].sort((a, b) => b - a));
    for (const s of shown) expect(s.x + s.width).toBeLessThanOrEqual(BOX.width);
    // Nothing is dropped at a break: one glyph per Chinese character.
    const face = shown[shown.length - 1]!.face;
    const han = shown.filter((s) => s.face === face);
    expect(han.reduce((n, s) => n + s.glyphs, 0)).toBe([...HAN].length);
    // The first line is filled: the Chinese starts on it, after the Bengali.
    expect(han[0]!.y).toBe(shown[0]!.y);
  });

  it("never starts a line with a comma or a full stop", async () => {
    let breaks = 0;
    for (let width = 100; width < 124; width += 2) {
      const { shown } = await readBack(
        await fill(
          await textForm(multi, { size: 12, box: { width, height: 150 } }),
          HAN,
        ),
      );
      const ids = shown.flatMap((s) => s.at.map((g) => g.id));
      expect(ids).toHaveLength([...HAN].length);
      const stops = new Set(
        [...HAN].flatMap((c, i) => (/[、，。]/u.test(c) ? [ids[i]!] : [])),
      );
      expect(stops.size).toBe(3);
      for (const line of shown.slice(1)) {
        breaks += 1;
        expect(stops.has(line.at[0]!.id), `width ${width}`).toBe(false);
      }
    }
    expect(breaks).toBeGreaterThan(30);
  });

  it("chooses a size at which every line is inside the box", async () => {
    const { shown } = await readBack(
      await fill(await textForm(multi), `${MIXED} ${HAN}`),
    );
    expect(shown[0]!.size).toBeGreaterThanOrEqual(8);
    for (const s of shown) {
      expect(s.y).toBeGreaterThan(0);
      expect(s.y + s.size * 0.8).toBeLessThan(BOX.height);
      expect(s.x + s.width).toBeLessThanOrEqual(BOX.width);
    }
  });

  it("keeps the breaks that were typed", async () => {
    const { shown } = await readBack(
      await fill(await textForm(multi, { size: 12 }), "রহিম\n王小明\nАнна"),
    );
    expect(new Set(shown.map((s) => s.y)).size).toBe(3);
  });
});

describe("choices", () => {
  const OPTIONS = [
    ["BD", "ঢাকা 达卡"],
    ["CTG", "Chattogram"],
    ["RU", "Иваново"],
  ] as const;

  async function choiceForm(
    kind: "dropdown" | "list",
    prior?: { value: string },
    options: readonly (readonly [string, string])[] = OPTIONS,
  ): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    const page = doc.addPage([PAGE.width, PAGE.height]);
    const form = doc.getForm();
    const field =
      kind === "dropdown"
        ? form.createDropdown("f")
        : form.createOptionList("f");
    field.setOptions(["a"]);
    field.addToPage(page, { ...BOX, borderWidth: 0 });
    form.createTextField("other").addToPage(page, { x: 30, y: 100 });
    await doc.save();
    field.acroField.dict.set(
      PDFName.of("Opt"),
      doc.context.obj(
        options.map((pair) => pair.map((s) => PDFHexString.fromText(s))),
      ),
    );
    field.acroField.setDefaultAppearance("/Helv 0 Tf 0 g");
    if (prior) {
      field.acroField.dict.set(
        PDFName.of("V"),
        PDFHexString.fromText(prior.value),
      );
      form.acroForm.dict.set(PDFName.of("NeedAppearances"), PDFBool.True);
    }
    form.markFieldAsClean(field.ref);
    return doc.save({ updateFieldAppearances: false });
  }

  it.each(["dropdown", "list"] as const)(
    "a %s shows an option that mixes two fonts and stores its export value",
    async (kind) => {
      const { shown, doc } = await readBack(
        await fill(await choiceForm(kind), ["BD"]),
      );
      expect(new Set(shown.map((s) => s.face)).size).toBeGreaterThanOrEqual(2);
      const rows = new Set(shown.map((s) => s.y));
      expect(rows.size).toBe(kind === "list" ? OPTIONS.length : 1);
      const v = doc
        .getForm()
        .getField("f")
        .acroField.dict.lookup(PDFName.of("V"))!;
      const stored = v instanceof PDFArray ? v.lookup(0) : v;
      expect((stored as PDFHexString).decodeText()).toBe("BD");
    },
  );

  it("an untouched choice in a form that asks for redrawing shows its name, not its export value", async () => {
    const form = await choiceForm("dropdown", { value: "BD" });
    const { bytes } = await applyFormValues(form, { other: "王" });
    const { shown, doc } = await readBack(bytes);
    // "BD" would be one Helvetica string; the name is two embedded runs.
    expect(shown.reduce((n, s) => n + s.glyphs, 0)).toBeGreaterThan(4);
    expect(new Set(shown.map((s) => s.face)).size).toBe(2);
    const v = doc
      .getForm()
      .getField("f")
      .acroField.dict.lookup(PDFName.of("V"));
    expect((v as PDFHexString).decodeText()).toBe("BD");
  });

  /**
   * Review finding (2026-12-23): the untouched choice was drawn by SELECTING
   * it again by its name. With two options of one name that stored the first
   * one's value, and a value outside the list made a fixed dropdown editable
   * or left a list box's form asking to be redrawn. Drawing changes no data.
   */
  const TWINS = [
    ["101", "Dhaka"],
    ["102", "Dhaka"],
    ["103", "Sylhet"],
  ] as const;
  const BENGALI_TWINS = [
    ["101", "ঢাকা"],
    ["102", "ঢাকা"],
  ] as const;
  it.each([
    ["dropdown", "a name two options share", "102", TWINS],
    ["list", "a name two options share", "102", TWINS],
    ["dropdown", "a Bengali name two options share", "102", BENGALI_TWINS],
    ["list", "a Bengali name two options share", "102", BENGALI_TWINS],
    ["dropdown", "a value outside its options", "9", TWINS],
    ["list", "a value outside its options", "9", TWINS],
  ] as const)(
    "an untouched %s with %s is drawn and keeps its data",
    async (kind, _, value, options) => {
      const form = await choiceForm(kind, { value }, options);
      const dataOf = async (bytes: Uint8Array) => {
        const doc = await PDFDocument.load(bytes);
        const { dict } = doc.getForm().getField("f").acroField;
        return ["V", "I", "Ff", "Opt"].map((key) =>
          String(dict.lookup(PDFName.of(key))),
        );
      };
      const before = await dataOf(form);
      expect(before[0]).toBe(String(PDFHexString.fromText(value)));
      const { bytes } = await applyFormValues(form, { other: "王" });
      expect(await dataOf(bytes)).toEqual(before);
      const doc = await PDFDocument.load(bytes);
      const normal = doc
        .getForm()
        .getField("f")
        .acroField.getWidgets()[0]!
        .getAppearances()!.normal as PDFRawStream;
      const ops = new TextDecoder().decode(decodePDFRawStream(normal).decode());
      // The name in the form's Helvetica, or in an embedded face's glyph ids.
      const name = options.find(([v]) => v === value)?.[1] ?? value;
      const inLatin = Buffer.from(kind === "list" ? options[0][1] : name);
      if (options === BENGALI_TWINS)
        expect(ops).toMatch(/<[0-9A-F]+>[^\]]*\] TJ/);
      else expect(ops).toContain(`<${inLatin.toString("hex").toUpperCase()}>`);
      const flag = PDFName.of("NeedAppearances");
      expect(doc.getForm().acroForm.dict.has(flag)).toBe(false);
    },
  );
});
