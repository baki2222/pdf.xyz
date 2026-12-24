// @vitest-environment node
import * as fontkit from "fontkit";
import type { FontkitFont, FontkitRun } from "fontkit";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BENGALI,
  BENGALI_WORDS,
  HINDI,
  HINDI_WORDS,
} from "@/tests/indic-words";
import { proveGlyphs, useNodeFontSource } from "@/tests/unicode-fonts";
import { FONT_PACKS, fontPack, type ShippedFace } from "./font-packs";
import { create, scriptRuns } from "./fontkit-by-script";
import { HANDWRITING_FACE_LIST } from "./handwriting";
import { readNotoTtf } from "./noto-source";
import { textToPdf } from "./text-to-pdf";
import {
  defaultFontkitModuleSource,
  embedDrawingFont,
  setFontkitModuleSource,
} from "./unicode-font";

/**
 * A line of two scripts (2026-12-23). fontkit shapes a whole string by the
 * script of its first letter, so "Name: " and a Bengali word gave the Bengali
 * word Latin rules: every pre-base vowel sign stood after its consonant and no
 * conjunct was formed, in every tool that draws text. A word BY ITSELF was
 * always shaped right, so it is the oracle here: beside anything else its
 * glyphs have to be its own, where the shaper puts them.
 */

type RawFontkit = { create(bytes: Uint8Array): FontkitFont };
/** The package itself, with nothing of ours in front. */
const raw = (face: ShippedFace) =>
  (fontkit as unknown as RawFontkit).create(readNotoTtf(face));
const ours = (face: ShippedFace) => create!(readNotoTtf(face));

/**
 * The package, asked for the fuller rules a joining script gets, and with
 * nothing remembered: it keeps the characters a glyph FIRST stood for and
 * shapes by them, so a line's form would depend on the lines before it.
 */
function rawPlacing(face: ShippedFace): FontkitFont {
  const font = Object.assign(raw(face), { placesGlyphs: true, _glyphs: {} });
  const layout = font.layout.bind(font);
  font.layout = (...args) => {
    font._glyphs = {};
    return layout(...args);
  };
  return font;
}

const ids = (run: FontkitRun) => run.glyphs.map((g) => g.id);
/** The text a line's glyphs stand for, as a reader copies it. */
const spelled = (run: FontkitRun) =>
  String.fromCodePoint(...run.glyphs.flatMap((g) => g.codePoints));

type Parts = { glyph: FontkitRun["glyphs"][number]; dx: number; dy: number }[];
/**
 * What is drawn: each outline's glyph id and where it stands, a joined glyph
 * (`cluster-glyphs.ts`) taken apart, and the width of the whole.
 */
function drawn(run: FontkitRun, from = 0) {
  let pen = from;
  const marks: string[] = [];
  run.glyphs.forEach((glyph, i) => {
    const { xAdvance, xOffset, yOffset } = run.positions[i]!;
    const { parts } = glyph as { parts?: Parts };
    for (const part of parts ?? [{ glyph, dx: 0, dy: 0 }]) {
      if (part.glyph.path.commands.length === 0) continue;
      const x = Math.round(pen + xOffset + part.dx);
      marks.push(`${part.glyph.id}@${x},${Math.round(yOffset + part.dy)}`);
    }
    pen += xAdvance;
  });
  return { marks, end: Math.round(pen) };
}
/** Everything a caller reads of a shaped line. */
const read = (run: FontkitRun) =>
  run.glyphs.map((g, i) => {
    const p = run.positions[i]!;
    return [
      g.id,
      g.advanceWidth,
      g.codePoints.join("+"),
      p.xAdvance,
      p.yAdvance,
      p.xOffset,
      p.yOffset,
    ].join("/");
  });

const INDIC = [
  {
    name: "Bengali",
    face: fontPack("bengali"),
    script: /\p{Script=Bengali}/u,
    words: BENGALI_WORDS,
  },
  {
    name: "Hindi",
    face: fontPack("latin"),
    script: /\p{Script=Devanagari}/u,
    words: HINDI_WORDS,
  },
];

describe("scriptRuns", () => {
  const RUNS: [string, string[]][] = [
    ["Name: লিখি", ["Name: ", "লিখি"]],
    ["লিখি means write", ["লিখি ", "means write"]],
    ["Md. রহিম (Rahim), ঢাকা", ["Md. ", "রহিম (", "Rahim), ", "ঢাকা"]],
    // Nothing before it: with the first run.
    ["(12) “লিখি” ok", ["(12) “লিখি” ", "ok"]],
    ["• 5. लिखित", ["• 5. लिखित"]],
    // A danda is Common in Unicode, so it ends whatever it stands after.
    ["লিখি। Yes। लिखित॥ No", ["লিখি। ", "Yes। ", "लिखित॥ ", "No"]],
    // Digits stay; Bengali digits are Bengali.
    ["PDF 2026 সালে ৩ page", ["PDF 2026 ", "সালে ৩ ", "page"]],
    // Joiners and accents belong to what they follow.
    ["a\u200cক\u200d্ষ", ["a\u200c", "ক\u200d্ষ"]],
    ["Ab́ç লি", ["Ab́ç ", "লি"]],
    // A mark with no letter of its own to sit on is not a run.
    ["PDFের", ["PDFে", "র"]],
    ["PDF-ে ok", ["PDF-ে ok"]],
    ["লিখি लिखित", ["লিখি ", "लिखित"]],
    ["Дата Ημέρα লিখি", ["Дата ", "Ημέρα ", "লিখি"]],
    // One line of Japanese is one run, whichever kind of letter comes first.
    ["漢字とカナー", ["漢字とカナー"]],
    ["PDF漢字 한국", ["PDF", "漢字 ", "한국"]],
    ["", [""]],
    [" 12, (3) ", [" 12, (3) "]],
    ["😀 লি 𝒳", ["😀 লি 𝒳"]],
  ];
  it.each(RUNS)("%s", (text, runs) => {
    expect(scriptRuns(text)).toEqual(runs);
    expect(scriptRuns(text).join("")).toBe(text);
  });

  it("knows every script the shipped faces hold", () => {
    const NONE = /^[\p{Script=Common}\p{Script=Inherited}\p{Co}\p{Cn}\p{M}]$/u;
    /** Is `c` a run of its own between a Bengali and a Latin letter? */
    const listed = (c: string) => scriptRuns(`ক${c}a`).length === 3;
    let letters = 0;
    for (const face of [...FONT_PACKS, ...HANDWRITING_FACE_LIST]) {
      const missed = raw(face)
        .characterSet.map((cp) => String.fromCodePoint(cp))
        .filter((c) => !NONE.test(c))
        .filter((c) => !/[\p{Script=Bengali}\p{Script=Latin}]/u.test(c))
        .filter((c) => (letters++, !listed(c)));
      expect(missed, face.id).toEqual([]);
    }
    expect(letters).toBeGreaterThan(50_000);
    // Control: a script no face holds is seen as unlisted by the same test.
    expect(listed("ก")).toBe(false);
    expect(scriptRuns("কa")).toEqual(["ক", "a"]);
  });
});

describe.each(INDIC)("$name beside other letters", (indic) => {
  /** Around the word: nothing, Latin, Cyrillic, Greek, signs, digits. */
  const BESIDE: [string, string][] = [
    ["here ", ""],
    ["Name: ", ""],
    ["", " here"],
    ["see ", " there"],
    ["a(", ") b"],
    ["“Quote” ‘", "’ end"],
    ["No. 12/", ", 34% x"],
    ["- item [", "]; next"],
    ["x", "y"],
    ["Дата: ", " год"],
    ["Ημέρα ", "।"],
    ["ok। ", "॥ ok"],
  ];

  it("a word is drawn with its own glyphs, wherever it stands", () => {
    const { face, words } = indic;
    const plain = raw(face);
    const placing = rawPlacing(face);
    const font = ours(face);
    let wrongBefore = 0;
    let joinedWords = 0;
    for (const word of words) {
      const own = placing.layout(word);
      if (font.layout(word).glyphs.some((g) => "parts" in g)) joinedWords++;
      for (const [before, after] of BESIDE) {
        const text = before + word + after;
        const line = font.layout(text);
        // The parts one after another: nothing else moved in or out.
        const first = drawn(plain.layout(before));
        const middle = drawn(own, first.end);
        const last = drawn(plain.layout(after), middle.end);
        expect(drawn(line), text).toEqual({
          marks: [...first.marks, ...middle.marks, ...last.marks],
          end: last.end,
        });
        expect(line.advanceWidth).toBe(
          line.positions.reduce((sum, p) => sum + p.xAdvance, 0),
        );
        // Every glyph missing from the face is one glyph, with one name.
        if (!ids(line).includes(0)) expect(spelled(line)).toBe(text);
      }
      const old = read(plain.layout(`here ${word}`)).slice(5);
      if (old.join() !== read(plain.layout(word)).join()) wrongBefore++;
    }
    // Control: the package alone gets most of these words wrong after Latin.
    expect(words.length).toBeGreaterThan(200);
    expect(wrongBefore).toBeGreaterThan(words.length * 0.6);
    expect(joinedWords).toBeGreaterThan(words.length * 0.6);
  }, 30_000);

  it("a word beside the other Indic script is its own too", () => {
    const font = ours(indic.face);
    const other = INDIC.find((i) => i !== indic)!.words;
    indic.words.forEach((word, i) => {
      // The other word has no glyphs in this face; it is only something else.
      const lead = `${other[i % other.length]!} `;
      const { marks } = drawn(font.layout(word), 0);
      const before = drawn(font.layout(lead));
      const line = drawn(font.layout(lead + word));
      expect(line.marks.slice(before.marks.length), lead + word).toEqual(
        drawn(font.layout(word), before.end).marks,
      );
      expect(marks.length).toBeGreaterThan(0);
    });
  });

  it("Fill Forms, which asks for the fuller rules, gets the same word", () => {
    const asking = Object.assign(ours(indic.face), { placesGlyphs: true });
    const font = ours(indic.face);
    for (const word of indic.words)
      expect(drawn(asking.layout(`Md. ${word}`)), word).toEqual(
        drawn(font.layout(`Md. ${word}`)),
      );
  });
});

describe("a caller that names the script", () => {
  it("gets that script for every run, as from the package", () => {
    const face = fontPack("bengali");
    const line = "Name: লিখি";
    const want = drawn(rawPlacing(face).layout(line, undefined, "latn"));
    const asked = ours(face).layout(line, undefined, "latn");
    expect(drawn(asked)).toEqual(want);
    expect(spelled(asked)).toBe(line);
    expect(drawn(ours(face).layout(line))).not.toEqual(want);
  });
});

describe("a vowel sign typed right after a Latin word", () => {
  it("brings no dotted circle, as before", () => {
    const face = fontPack("bengali");
    const circle = raw(face).layout("◌").glyphs[0]!.id;
    expect(circle).toBeGreaterThan(0);
    // Control: at the start of a Bengali run the shaper does add one.
    expect(ids(raw(face).layout("ের"))).toContain(circle);
    for (const text of ["PDFের", "emailে", "PDF-ের"])
      expect(ids(ours(face).layout(text)), text).not.toContain(circle);
  });
});

/** Deterministic, so a failure can be run again. */
function random(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % below;
  };
}

/** What a face's one-script lines are made of: its own letters and signs. */
function alphabets(face: ShippedFace): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const signs: string[] = [];
  const NAMES = [
    "Latin",
    "Greek",
    "Cyrillic",
    "Bengali",
    "Devanagari",
    "Hangul",
  ].map((name) => [name, new RegExp(`\\p{Script=${name}}`, "u")] as const);
  const CJK =
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Bopomofo}]/u;
  for (const cp of raw(face).characterSet) {
    const c = String.fromCodePoint(cp);
    const name = CJK.test(c) ? "CJK" : NAMES.find(([, re]) => re.test(c))?.[0];
    if (name) out.set(name, [...(out.get(name) ?? []), c].slice(-4000));
    else if (/\p{Script=Common}|\p{Script=Inherited}/u.test(c)) signs.push(c);
  }
  out.set("signs", signs);
  return out;
}

/** Does the shaper move a glyph, or take its room away? Then it is joined. */
const moves = (run: FontkitRun) =>
  run.positions.some(
    (p, i) =>
      p.xOffset !== 0 ||
      p.yOffset !== 0 ||
      (p.xAdvance === 0 && run.glyphs[i]!.advanceWidth !== 0),
  );

/*
 * Until 2026-12-23 this held for Bengali and Hindi too. They are joined now,
 * so what holds for them is the place of every outline, and the text.
 */
describe("a text of one script is what it always was, but for what the shaper moves", () => {
  it.each([...FONT_PACKS, ...HANDWRITING_FACE_LIST])(
    "$id: every glyph, advance and offset",
    (face) => {
      const plain = raw(face);
      const placing = rawPlacing(face);
      const font = ours(face);
      const next = random(face.bytes);
      const sets = alphabets(face);
      const signs = [...sets.get("signs")!, "\u200d", "\u200c", " ", " "];
      let lines = 0;
      let placed = 0;
      // Some handwriting faces make the package itself throw on a rare sign
      // (a glyph past the end of the file); the same throw is the same result.
      const outcome = <T>(see: () => T): T | string => {
        try {
          return see();
        } catch (error) {
          return String(error);
        }
      };
      for (const [name, letters] of sets) {
        expect(letters.length, name).toBeGreaterThan(0);
        for (let i = 0; i < 400; i++) {
          let text = "";
          for (let n = 1 + next(12); n > 0; n--)
            text +=
              next(4) === 0
                ? signs[next(signs.length)]
                : letters[next(letters.length)];
          expect(scriptRuns(text)).toEqual([text]);
          const joining = /Bengali|Devanagari/.test(name);
          const before = joining ? placing : plain;
          const now = outcome(() => font.layout(text));
          const then = outcome(() => before.layout(text));
          const at = JSON.stringify(text);
          if (typeof now === "string" || typeof then === "string") {
            expect(now, at).toBe(then);
          } else if (joining || moves(then)) {
            placed++;
            expect(
              outcome(() => drawn(now)),
              at,
            ).toEqual(outcome(() => drawn(then)));
            if (joining && !ids(now).includes(0))
              expect(spelled(now), at).toBe(text);
          } else {
            lines++;
            expect(read(now), at).toEqual(read(then));
          }
        }
      }
      expect(lines).toBeGreaterThan(400);
      if (sets.has("Bengali") || sets.has("Devanagari"))
        expect(placed).toBeGreaterThan(399);
    },
    60_000,
  );

  describe("and so is the file", () => {
    let restore: () => void;
    beforeAll(() => {
      restore = useNodeFontSource();
    });
    afterAll(() => {
      setFontkitModuleSource(defaultFontkitModuleSource());
      restore();
    });

    const ONE_SCRIPT: Record<string, string> = {
      Russian: "Секретный отчёт № 5 «да»",
      Greek: "Απόρρητο έγγραφο 7",
      Polish: "Zażółć gęślą jaźń, 12",
      Korean: "기밀 문서 3",
      Japanese: "機密の書類、カナー 4",
      Chinese: "机密文件测试（5）",
    };
    async function file(text: string, source: "ours" | "package") {
      setFontkitModuleSource(
        source === "ours"
          ? defaultFontkitModuleSource()
          : () => import("fontkit") as never,
      );
      const doc = await PDFDocument.create({ updateMetadata: false });
      const font = await embedDrawingFont(doc, [text]);
      doc.addPage([900, 200]).drawText(text, { x: 10, y: 90, size: 9, font });
      const width = font.widthOfTextAtSize(text, 9);
      return { bytes: Buffer.from(await doc.save()), width };
    }

    it.each(Object.entries(ONE_SCRIPT))(
      "%s, byte for byte",
      async (_, text) => {
        const now = await file(text, "ours");
        const then = await file(text, "package");
        expect(now.width).toBe(then.width);
        expect(now.bytes.equals(then.bytes)).toBe(true);
      },
      60_000,
    );

    // Bengali and Hindi were in the list above until their letters were joined.
    it.each([
      ["Bengali", BENGALI.slice(0, 40).join(" ") + "। (১২), 34%"],
      ["Hindi", HINDI.slice(0, 40).join(" ") + "॥ [५] 6"],
      ["a line of two scripts", "Name: লিখি"],
    ])("control: the same comparison sees %s", async (_, text) => {
      const now = await file(text, "ours");
      const then = await file(text, "package");
      expect(now.bytes.equals(then.bytes)).toBe(false);
    });

    it("a mixed line reaches the page: glyphs, width and copied text agree", async () => {
      setFontkitModuleSource(defaultFontkitModuleSource());
      const word = "নির্দেশিকা";
      const alone = await proveGlyphs((await file(word, "ours")).bytes);
      const line = await proveGlyphs(
        (await file(`Name: ${word}`, "ours")).bytes,
      );
      expect(line.notdefIds).toEqual([]);
      expect(line.unreadableIds).toEqual([]);
      expect(line.emptyOutlineIds).toEqual(alone.emptyOutlineIds);
      expect(line.untranslatableIds).toEqual([]);
      // The word reads back exactly as it does by itself.
      expect(line.extractedText).toBe(`Name: ${alone.extractedText}`);
      const sum =
        (await file("Name: ক", "ours")).width -
        (await file("ক", "ours")).width +
        (await file(word, "ours")).width;
      expect((await file(`Name: ${word}`, "ours")).width).toBeCloseTo(sum, 6);
    });

    /*
     * INVERTED 2026-12-23, the day it was written: "a joined word in a mixed
     * line copies back changed" and "a part the shaper moves is drawn at its
     * plain advance" (the second is `cluster-glyphs.test.ts` now).
     */
    it("a joined word copies back as typed, alone and in a mixed line", async () => {
      const copied = async (text: string, source: "ours" | "package") =>
        (await proveGlyphs((await file(text, source)).bytes)).extractedText;
      for (const word of ["কর্মী", "গোপনীয়", "हिन्दी", "कर्म"])
        for (const text of [word, `Name: ${word}`]) {
          expect(await copied(text, "ours")).toBe(text);
        }
      // Control: the package alone loses the reph of this one.
      expect(await copied("কর্মী", "package")).not.toBe("কর্মী");
    });

    it("the tool itself: Text to PDF draws the word as it draws it alone", async () => {
      setFontkitModuleSource(defaultFontkitModuleSource());
      const alone = await proveGlyphs(await textToPdf("লিখি", {}));
      const line = await proveGlyphs(await textToPdf("Name: লিখি", {}));
      expect(line.extractedText).toContain("Name: ");
      expect(line.extractedText.replace("Name: ", "")).toBe(
        alone.extractedText,
      );
      expect(alone.extractedText).toContain("লিখি");
    });
  });
});
