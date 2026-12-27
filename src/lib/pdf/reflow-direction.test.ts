import { describe, expect, it } from "vitest";
import {
  isFromTheLeft,
  isMostlyFromTheRight,
  languageShown,
  numbersApart,
  readsFromTheRight,
} from "./reflow-direction";

const kept = (text: string) =>
  numbersApart(text).flatMap(({ text, keep }) => (keep ? [text] : []));

describe("the language letters show", () => {
  it.each([
    ["he", "שלום לכל הילדים"],
    ["ar", "فاتورة ضريبية إلى المكتب"],
    ["fa", "گزارش بازدید از کارخانه"],
    ["ur", "ہم نے شہر کی دکان سے خریدا"],
    // No letter of one language alone, two scripts, and mostly English.
    [null, "سلام"],
    [null, "שלום سلام"],
    [null, "The Hebrew word שלום means peace"],
    [null, "Plain English"],
    [null, "15/01/2027"],
  ])("%s: %s", (language, text) => {
    expect(languageShown(text)).toBe(language);
  });
});

describe("the side text starts at", () => {
  it("is that of most of its words", () => {
    expect(readsFromTheRight("SAP هو النظام الذي نعمل به", false)).toBe(true);
    expect(readsFromTheRight("The meeting with שלום starts", true)).toBe(false);
  });
  it("is the document's where the words do not say", () => {
    expect(readsFromTheRight("15/01/2027", true)).toBe(true);
    expect(readsFromTheRight("15/01/2027", false)).toBe(false);
  });
  it("a document is from the right when most of its letters are", () => {
    expect(isMostlyFromTheRight("שלום abc")).toBe(true);
    expect(isMostlyFromTheRight("שלום Good morning")).toBe(false);
    expect(isMostlyFromTheRight("123")).toBe(false);
  });
  it("a phrase from the left has a letter, and none from the right", () => {
    expect(isFromTheLeft("Support Plan (yearly).")).toBe(true);
    expect(isFromTheLeft("Plan שנתי")).toBe(false);
    expect(isFromTheLeft("12.50")).toBe(false);
  });
});

/**
 * Which numbers a browser turns round in a line from the right was seen in
 * Chromium 149: `e2e/right-to-left-reflow.spec.ts` looks at the page itself.
 */
describe("numbers kept from left to right", () => {
  it.each([
    "-120.50",
    "$1,250.00",
    "-₪40",
    "+966 11 234 5678",
    "2027-01-15",
    "03-1234567",
    "(02) 654-3210",
    "-۱۲۰",
  ])("%s", (number) => {
    expect(kept(number)).toEqual([number]);
    expect(kept(`סכום ${number} סכום`)).toEqual([number]);
    expect(kept(`المبلغ ${number}.`)).toEqual([number]);
  });

  it.each([
    "15/01/2027",
    "1,250.00",
    "24/7",
    "10:30",
    "5-7",
    "INV-2026-004",
    "15%",
  ])("not %s, which is right as it is", (number) => {
    expect(kept(`סכום ${number} סכום`)).toEqual([]);
  });

  it("loses nothing of the text", () => {
    const text = "א -5, ב +966 11 234 5678 ג (02) 654-3210.";
    expect(
      numbersApart(text)
        .map((p) => p.text)
        .join(""),
    ).toBe(text);
    expect(numbersApart("")).toEqual([]);
  });
});
