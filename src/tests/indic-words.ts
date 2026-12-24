/**
 * Bengali and Hindi words whose letters join, for the tests of
 * `fontkit-by-script.ts` and `cluster-glyphs.ts`.
 */

/** Pre-base vowels, reph, ya-phala, ra-phala, conjuncts, split vowels, marks. */
export const BENGALI = (
  "লিখি কিছু বিষয় নিচে দিন তিনি মেয়ে ছেলে দেশ বৈশাখ চৈত্র দৈনিক কৈশোর " +
  "গোপনীয় বোন ভোর নৌকা মৌমাছি পৌষ সৌরভ কর্ম ধর্ম পূর্ব মর্জি দার্জিলিং " +
  "বর্ষা কার্তিক সার্টিফিকেট পার্টি নির্দেশ তর্কে ব্যক্তি ব্যাংক সত্য অন্য " +
  "বিদ্যুৎ শিক্ষা রাষ্ট্র স্ত্রী চন্দ্র রবীন্দ্রনাথ বিজ্ঞান জ্ঞান প্রিয় ক্লিনিক শক্তি " +
  "বাঙ্কি উজ্জ্বল স্বাস্থ্য সম্প্রতি কৃষ্ণ লক্ষ্মী স্ক্র ল্ম্র উপজেলা টি চাঁদ দুঃখ " +
  "রিং উৎস র\u200d্যাব ক্\u200cষ হৃদয় গুরু রূপ শুভ ঐতিহ্য"
).split(" ");
export const HINDI = (
  "हिन्दी लिखित किताब दिन मिठाई निधि स्थिति विद्यार्थी कर्म धर्म पूर्व " +
  "वर्षा कार्यालय शर्मा निर्देश तर्कि र्कि सत्य राज्य क्या शक्ति प्रिय " +
  "क्षेत्र त्रिशूल ज्ञान श्री राष्ट्रीय चन्द्र विज्ञान द्वितीय उज्ज्वल स्त्री " +
  "प्रश्न ब्राह्मण चिह्न कोई और कौन मैं हैं नौकरी दुःख चाँद ज़िन्दगी पढ़िए " +
  "ट्रक ड्रिल गुरु रूप हृदय कृष्ण ऋषि क्\u200dया क्\u200cष अॉ"
).split(" ");

/** Every consonant with a pre-base vowel, reph, ya-phala and a conjunct. */
export function syllables(
  base: number,
  preBase: readonly number[],
  ka: number,
) {
  const s = String.fromCodePoint;
  const virama = s(base + 0x4d);
  const ra = s(base + 0x30);
  const out: string[] = [];
  for (let c = base + 0x15; c <= base + 0x39; c++) {
    const letter = s(c);
    if (!/\p{L}/u.test(letter)) continue;
    const vowel = s(preBase[c % preBase.length]!);
    out.push(
      letter + vowel,
      ra + virama + letter + vowel,
      letter + virama + s(base + 0x2f) + vowel,
      s(ka) + virama + letter + vowel,
      letter + virama + ra + vowel,
    );
  }
  return out;
}

const s = String.fromCodePoint;

/** gram, prashna, sri, Rabindranath: seen drawn wrong on 2026-12-23. */
export const SEEN_WRONG = [
  s(0x997, 0x9cd, 0x9b0, 0x9be, 0x9ae),
  s(0x9aa, 0x9cd, 0x9b0, 0x9b6, 0x9cd, 0x9a8),
  s(0x9b6, 0x9cd, 0x9b0, 0x9c0),
  s(
    0x9b0,
    0x9ac,
    0x9c0,
    0x9a8,
    0x9cd,
    0x9a6,
    0x9cd,
    0x9b0,
    0x9a8,
    0x9be,
    0x9a5,
  ),
];

/**
 * A letter with the short i sign, and a reph over a LATER letter. Seen on
 * 2026-12-23: the reph jumped back onto the letter with the sign, so "nirman"
 * (construction) was drawn as "rniman".
 */
export const REPH_AFTER_SHORT_I = [
  // nirbachan
  "9a8 9bf 9b0 9cd 9ac 9be 99a 9a8",
  // jyotirmoy
  "99c 9cd 9af 9cb 9a4 9bf 9b0 9cd 9ae 9df",
  // nirman
  "9a8 9bf 9b0 9cd 9ae 9be 9a3",
  // nirbhor
  "9a8 9bf 9b0 9cd 9ad 9b0",
  // nirdharon
  "9a8 9bf 9b0 9cd 9a7 9be 9b0 9a3",
  // nirjaton
  "9a8 9bf 9b0 9cd 9af 9be 9a4 9a8",
  // nirjon
  "9a8 9bf 9b0 9cd 99c 9a8",
  // nirmol
  "9a8 9bf 9b0 9cd 9ae 9b2",
  // nirgoto
  "9a8 9bf 9b0 9cd 997 9a4",
  // nirlojjo
  "9a8 9bf 9b0 9cd 9b2 99c 9cd 99c",
  // poriborton
  "9aa 9b0 9bf 9ac 9b0 9cd 9a4 9a8",
  // poridorshon
  "9aa 9b0 9bf 9a6 9b0 9cd 9b6 9a8",
  // poricorja
  "9aa 9b0 9bf 99a 9b0 9cd 9af 9be",
  // onirban
  "985 9a8 9bf 9b0 9cd 9ac 9be 9a3",
  // bisorjon
  "9ac 9bf 9b8 9b0 9cd 99c 9a8",
  // bitorko
  "9ac 9bf 9a4 9b0 9cd 995",
  // biborton
  "9ac 9bf 9ac 9b0 9cd 9a4 9a8",
  // bimorsho
  "9ac 9bf 9ae 9b0 9cd 9b6",
  // bohirbhuto
  "9ac 9b9 9bf 9b0 9cd 9ad 9c2 9a4",
  // mirzapur
  "9ae 9bf 9b0 9cd 99c 9be 9aa 9c1 9b0",
].map((codes) => s(...codes.split(" ").map((c) => parseInt(c, 16))));

/** Every Bengali word here, by itself. */
export const BENGALI_WORDS = [
  ...SEEN_WRONG,
  ...REPH_AFTER_SHORT_I,
  ...BENGALI,
  ...syllables(0x980, [0x9bf, 0x9c7, 0x9c8, 0x9cb, 0x9cc], 0x995),
];

/** Every Hindi word here, by itself. */
export const HINDI_WORDS = [...HINDI, ...syllables(0x900, [0x93f], 0x915)];
