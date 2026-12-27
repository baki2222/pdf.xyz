/**
 * Lam and alef, one shape on the page (2026-12-27). Until that day only the
 * article before an alef was looked for, and the FIRST such pair of a word was
 * joined, not the one that was found: "الاتصال" came out as "االتصلا". A
 * contract in a font that names the shape as it is read had a word in twelve
 * wrong.
 */
import { describe, expect, it } from "vitest";
import { lamAlefNames, lamAlefShapes, type LamAlefNames } from "./lam-alef";
import { drawnParts } from "./reading-letters";

const SHAPE = /ل[اأإآ]|./gu;
/** `typed` as poppler gives it from a file that names the shape as read. */
const asRead = (typed: string) => typed.match(SHAPE)!.reverse().join("");
/** The same from a file that names it as it is drawn. */
const asDrawn = (typed: string) => [...typed].reverse().join("");
const read = (drawn: string, names: LamAlefNames) =>
  drawnParts(drawn, { signsFirst: false, lamAlef: names }).reverse().join("");

const PLAIN: LamAlefNames = {
  asRead: true,
  drawnAlone: false,
  drawnJoined: false,
  arabic: true,
  uyghur: false,
};

const HAVE_IT = (
  "الأول الآن الاتصال الاستقلال الإخلاء الإسلام الآلات الاستهلاك لا إلا لأن " +
  "خلال حلال احتلال استغلال وكلاء عملاء زملاء دلائل لائحة ثلاثين الثلاثاء " +
  "معاملات اتصالات مجلات رحلات للاستفسار اللازمة اللاعبين اللاحقة إعلان " +
  "إطلاق أملاك أولاد أعلاه اختلاف امتلاك انطلاق استلام علاقة ملاحظات سلامة " +
  "دلالة جلالة خلاله ثـــلاثين كلام بلاد خلافات ولاية الولايات صلاحية تلاميذ بالاتفاق"
).split(" ");
/** Each has an alef and then a lam, which come with the letters of a word above. */
const HAVE_IT_NOT = (
  "عالم العالم المالك قالت حالة الحالات المال أموال رسالة رسائل مقالات أعمال " +
  "خالد سالم صالح مصالح شمال إرسال مجال احتمال عمال بالعقد والعقد تعالى " +
  "معالجة مطالبة الطالب غالبا المبالغ المالية التالي الحالي الإجمالي الثالث " +
  "رجال جمال أجيال أطفال عبدالله عبدالرحمن عبداللطيف والله والليل باللغة " +
  "تالله سأل مسألة أسألك تأليف كفالة وكالة وكالات إقالة استقالة خيال هالة"
).split(" ");
/** Both readings are words, or could be: the letters do not tell. */
const EITHER = "سلام طلاب ثلاثة علاج صلاح لاحق مثلا فعلا قليلا".split(" ");

describe("a file that names the shape as it is read", () => {
  it.each(HAVE_IT)("%s", (word) => {
    expect(read(asRead(word), PLAIN)).toBe(word);
    // Before the page has shown it, too, but for the words with "لل".
    if (!word.startsWith("لل"))
      expect(read(asRead(word), { ...PLAIN, asRead: false })).toBe(word);
  });

  it.each(HAVE_IT_NOT)("%s keeps its alef before its lam", (word) => {
    expect(read(asRead(word), PLAIN)).toBe(word);
  });

  it("a stretched line between the two is no shape, and one beside it is", () => {
    expect(read(asDrawn("وكـاـلء"), PLAIN)).toBe("وكـاـلء");
    expect(read(asRead("خـلال"), PLAIN)).toBe("خـلال");
  });

  it("a word that could be another is read as that one: still wrong", () => {
    for (const word of EITHER) {
      const other = word.replace(/لا/u, "ال");
      expect(asRead(word)).toBe(asDrawn(other));
      expect(read(asRead(word), PLAIN)).toBe(other);
    }
  });

  it("Persian and Urdu words that end in an alef, a lam and a te stay", () => {
    const names = { ...PLAIN, arabic: false };
    for (const word of ["وکالت", "عدالت", "حالت", "رسالت"])
      expect(read(asRead(word), names)).toBe(word);
    for (const word of ["اطلاع", "املاک", "علاقہ", "خلال"])
      expect(read(asRead(word), names)).toBe(word);
  });

  it("alef maksura in the shape, but not inside a word of Uyghur", () => {
    expect(read("ىلع", PLAIN)).toBe("على");
    expect(read("لىي", PLAIN)).toBe("يلى");
    expect(read("لىي", { ...PLAIN, uyghur: true })).toBe("يىل");
  });
});

describe("a file that names the shape as it is drawn", () => {
  it("keeps every word", () => {
    const words = [...HAVE_IT, ...HAVE_IT_NOT];
    const names = lamAlefNames(words.map(asDrawn));
    expect(names).toMatchObject({
      asRead: false,
      drawnAlone: true,
      drawnJoined: true,
    });
    const wrong = words.filter((w) => read(asDrawn(w), names) !== w);
    expect(wrong).toEqual([]);
    // Persian on a page without a letter of its own: only the names tell.
    expect(names.arabic).toBe(true);
    expect(read(asDrawn("عدالت"), names)).toBe("عدالت");
  });
});

describe("lamAlefNames", () => {
  it("tells the ways apart by words that have one reading", () => {
    expect(lamAlefNames(["الأول", "الاسم"].map(asRead)).asRead).toBe(true);
    // The article is no sign of it, and neither is the word for riyal.
    for (const words of [["دقعلا", "غلبملا"], ["ريال"], ["الله"]])
      expect(lamAlefNames(words)).toMatchObject({
        asRead: false,
        drawnAlone: false,
        drawnJoined: false,
      });
  });

  it("sees a file that names only the shape by itself as it is drawn", () => {
    const names = lamAlefNames([asDrawn("لا"), asDrawn("أولاد")]);
    expect(names).toMatchObject({ drawnAlone: true, drawnJoined: false });
    const both = lamAlefNames([asDrawn("لا"), asRead("الأول")]);
    expect(both.asRead).toBe(false);
    expect(read(asRead("خلال"), names)).toBe("خلال");
  });
});

describe("lamAlefShapes", () => {
  it("a longer row of letters than any word has is left as it is", () => {
    const row = (pairs: number) => [..."لا".repeat(pairs)];
    expect(lamAlefShapes(row(20), PLAIN).size).toBeGreaterThan(0);
    expect(lamAlefShapes(row(21), PLAIN).size).toBe(0);
  });
});
