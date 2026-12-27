/**
 * Which letters each typeface has, for PDF to Word (2026-12-27). A word may
 * name a typeface only when the family has every letter of it: naming one that
 * has not would override Word's own choice of a font for that script.
 *
 * Read from the font files Windows and Office install, in all their cuts, on
 * 2026-12-27 (`src/tests/fixtures/typeface-letters.json`, which says how). Two
 * things in them are not what one would think:
 *
 *  - the italic cuts of Arial, Times New Roman, Courier New and Calibri have no
 *    Arabic. Word slants the upright one for them, in the same family. For
 *    Segoe UI, whose italics have no Hebrew either, it takes Arial or Tahoma;
 *  - many families have the letters of Russian and not those of Kazakh, and
 *    only some have the old Greek accents. So letters are counted, not scripts.
 *
 * Latin letters are not looked up: such a word took its family before this
 * table was made. Digits and signs are not letters, and pass.
 */

/** Greek of today (some fonts name its mu the micro sign), and Russian, Ukrainian, Belarusian, Bulgarian, Serbian. */
const BASIC =
  "b5 386 388-38a 38c 38e-3a1 3a3-3ce 401-40c 40e-44f 451-45c 45e-45f 490-491";
/** All of Greek and Cyrillic, their accents, and a Ukrainian apostrophe. */
const WIDE = "b5 2bc 300-36f 370-3ff 400-52f 1f00-1fff 2126";
/** Hebrew with its points, and the forms that hold a letter and its point. */
const HEBREW = "591-5bd 5bf 5c1-5c2 5c4-5c5 5c7 5d0-5ea 5f0-5f2 fb1d-fb4f";
/** Arabic, Persian, Urdu, Kurdish, Pashto, Sindhi, Uyghur, and most forms. */
const ARABIC =
  "610-61a 620-669 66e-6d3 6d5-6dc 6df-6e8 6ea-6fc 6ff 750-77f 8a0-8b4 8b6-8bd 8d4-8e1 8e3-8ff fb50-fbb1 fbd3-fbff fc5e-fc63 fcf2-fcf4 fd3c-fd3d fdf2 fdf4 fdfa-fdfb fe70-fe74 fe76-fe80 fe83-fefc";
/** Aptos and Bahnschrift. */
const APTOS = "b5 300-304 306-30c 370-3ff 400-481 483-4ff 51a-51d 524-525";

/** What each family has beside Latin. One not here has nothing else. */
export const FAMILY_LETTERS: Readonly<Record<string, string>> = {
  Aptos: APTOS,
  "Aptos Narrow": APTOS,
  Arial: `${WIDE} ${HEBREW} ${ARABIC}`,
  "Arial Black": BASIC,
  "Arial Narrow": BASIC,
  Bahnschrift: APTOS,
  "Book Antiqua": BASIC,
  "Bookman Old Style": BASIC,
  Calibri: `${WIDE} ${HEBREW} ${ARABIC}`,
  "Calibri Light": `${WIDE} ${HEBREW} ${ARABIC}`,
  Cambria: WIDE,
  Candara: `${BASIC} 2bc 300-304 306-30c 400-45f 492-493 49a-49b 4b0-4b3`,
  Century: BASIC,
  "Century Gothic": BASIC,
  "Comic Sans MS": BASIC,
  Consolas: WIDE,
  Constantia: `${BASIC} 300-304 306-30c 400-45f`,
  Corbel: `${BASIC} 2bc 300-304 306-30c 400-45f 492-493 49a-49b 4b0-4b3`,
  "Courier New": `${WIDE} ${HEBREW} ${ARABIC}`,
  "Franklin Gothic Medium": BASIC,
  Garamond: BASIC,
  Georgia: `${BASIC} 300-302 306 308`,
  Impact: BASIC,
  "Lucida Console": BASIC,
  "Lucida Sans Unicode": `${BASIC} 300-341 490-4c4 5b0-5b9 5bb-5bd 5bf 5c1-5c2 5d0-5ea 5f0-5f2`,
  "Palatino Linotype": `${BASIC} 300-301 400-45f 490-493 496-49d 4a0-4a3 4ae-4b3 4b6-4bb 4d8-4d9 4e8-4e9 1f00-1fff`,
  "Segoe UI": `${WIDE} ${HEBREW} ${ARABIC}`,
  Tahoma: `${WIDE} ${HEBREW} ${ARABIC}`,
  "Times New Roman": `${WIDE} ${HEBREW} ${ARABIC}`,
  "Trebuchet MS": `${BASIC} 401-44f 451-45f`,
  Verdana: `${BASIC} 300-303 306 308 401-44f 451-45f 492-493 496-497 49a-49d 4a2-4a3 4ae-4b5 4b8-4bb 4d8-4d9 4e8-4e9`,
};
/** Families whose italic cut lacks letters that Word takes elsewhere. */
const UPRIGHT_ONLY: Readonly<Record<string, RegExp>> = {
  "Segoe UI": /[\u0590-\u08ff\ufb1d-\ufeff]/,
};

const LATIN = /\p{Script=Latin}/u;
const LETTERS = /[\p{L}\p{M}]/gu;
/** A letter outside Latin: what the table is asked about. */
const OTHER_LETTER = /(?!\p{Script=Latin})\p{L}/u;

const has = new Map(
  Object.entries(FAMILY_LETTERS).map(([family, letters]) => [
    family,
    new RegExp(
      `[${letters.replace(/[0-9a-f]+/g, "\\u{$&}").replaceAll(" ", "")}]`,
      "u",
    ),
  ]),
);

/** Whether `family` can draw every letter of `text`, so the word may name it. */
export function hasLetters(
  family: string,
  text: string,
  italic = false,
): boolean {
  if (!OTHER_LETTER.test(text)) return true;
  const own = has.get(family);
  if (!own || (italic && UPRIGHT_ONLY[family]?.test(text))) return false;
  return text.match(LETTERS)!.every((ch) => own.test(ch) || LATIN.test(ch));
}

/*
 * ── FAMILIES OF OTHER SCRIPTS, KEPT BY THEIR OWN NAME ───────────────────────
 *
 * Seen in Word 16 on 2026-12-27, on Windows in English: Chinese without a font
 * name opens in MS Mincho, a Japanese typeface, and so does Japanese that was
 * in a sans-serif. With the family's name it opens in that family, also in one
 * that Office fetches only when a document names it. While such a one was not
 * there, Word took Microsoft YaHei, Microsoft JhengHei, Yu Gothic or Malgun
 * Gothic, never worse than without a name. Vrinda was the one of the Indian
 * families that Word drew so; for the others it drew Nirmala UI either way.
 *
 * Only the PDF's own font name gives one of these, there is no substitute. And
 * only a word in the letters below takes it, so what surrounds it is as it was.
 */

/** A lead byte and a trail byte for every sign of an East Asian code page. */
function codePage(name: string): () => ReadonlySet<string> {
  let signs: Set<string> | undefined;
  return () => {
    if (signs) return signs;
    const pairs: number[] = [];
    for (let lead = 0x81; lead < 0xff; lead++)
      for (let trail = 0x40; trail < 0xff; trail++) pairs.push(lead, trail, 10);
    const lines = new TextDecoder(name).decode(new Uint8Array(pairs));
    return (signs = new Set(
      lines
        .split("\n")
        .filter((sign) => /^(?![\ue000-\uf8ff\ufffd])\P{ASCII}$/u.test(sign)),
    ));
  };
}
/** The families for Japanese and Korean have what their code page has. */
const JAPANESE = codePage("shift_jis");
const HALF_WIDE_KANA = /[\uff66-\uff9d]/;
const KOREAN = codePage("euc-kr");
/** Every Chinese sign of Unicode's first block, kana, and Bopomofo. */
const CHINESE =
  /[\u3005-\u3007\u3041-\u3093\u30a1-\u30f6\u30fc-\u30fe\u3105-\u3129\u4e00-\u9fa5]/;
const BENGALI =
  /[\u0981-\u0983\u0985-\u098c\u098f\u0990\u0993-\u09a8\u09aa-\u09b0\u09b2\u09b6-\u09b9\u09bc-\u09c4\u09c7\u09c8\u09cb-\u09ce\u09d7\u09dc\u09dd\u09df-\u09e3\u09e6-\u09f1]/;

type HasLetter = (letter: string) => boolean;
const OWN_LETTERS: readonly (readonly [HasLetter, readonly string[]])[] = [
  [
    (ch) => CHINESE.test(ch),
    [
      "SimSun",
      "NSimSun",
      "SimHei",
      "FangSong",
      "KaiTi",
      "Microsoft YaHei",
      "DengXian",
      "MingLiU",
      "PMingLiU",
      "Microsoft JhengHei",
    ],
  ],
  [
    (ch) => JAPANESE().has(ch) || HALF_WIDE_KANA.test(ch),
    [
      "MS Mincho",
      "MS PMincho",
      "MS Gothic",
      "MS PGothic",
      "Meiryo",
      "Yu Gothic",
      "Yu Mincho",
    ],
  ],
  [
    (ch) => KOREAN().has(ch),
    ["Malgun Gothic", "Batang", "Gulim", "Dotum", "Gungsuh"],
  ],
  [(ch) => BENGALI.test(ch), ["Vrinda"]],
];
const OWN = new Map(
  OWN_LETTERS.flatMap(([hasLetter, families]) =>
    families.map((family) => [family, hasLetter] as const),
  ),
);
/** Families of scripts Office's own Latin families do not have. */
export const OTHER_SCRIPT_FAMILIES: readonly string[] = [...OWN.keys()];
/** "SimSun" is "Sim Sun" once its name was taken apart (`familyOf`). */
const squeezed = (name: string) => name.toLowerCase().replace(/\s+/g, "");
const OWN_BY_NAME = new Map(
  OTHER_SCRIPT_FAMILIES.map((family) => [squeezed(family), family]),
);

/** The one of {@link OTHER_SCRIPT_FAMILIES} a PDF font's family is, or null. */
export function otherScriptFamily(family: string): string | null {
  return OWN_BY_NAME.get(squeezed(family)) ?? null;
}

const EAST_ASIAN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\u30fc]/u;
const OTHER_SCRIPT = new RegExp(
  `${EAST_ASIAN.source}|\\p{Script=Bengali}`,
  "u",
);

/** Does `text` have a letter that only such a family can have? */
export const inOtherScript = (text: string) => OTHER_SCRIPT.test(text);
/** Does Word take the letters of `text` from `w:eastAsia`? */
export const isEastAsian = (text: string) => EAST_ASIAN.test(text);

/** Whether `family`, one of these, has every letter of `text`. */
export function hasOwnLetters(family: string, text: string): boolean {
  const own = OWN.get(family)!;
  return (text.match(/[\p{L}\p{M}\p{Nd}]/gu) ?? []).every(
    (ch) => /^[\x20-\x7e]$/.test(ch) || own(ch),
  );
}
