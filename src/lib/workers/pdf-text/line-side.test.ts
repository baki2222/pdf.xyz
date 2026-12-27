/**
 * The side a line of two scripts starts at (2026-12-27). Until that day the
 * script with more words won, and "البرنامج: Microsoft Word" came out as
 * "Microsoft Word :البرنامج".
 */
import { describe, expect, it } from "vitest";
import { startsRight } from "./line-side";
import type { FlowLine } from "./parse";
import { readsFromLeft, readsFromRight } from "./reading-letters";

/** A line as it is drawn, its words from left to right. */
const line = (drawn: string) =>
  ({
    words: drawn.split(" ").map((text) => ({ text })),
  }) as unknown as FlowLine;
const right = (lines: string[], page = false) => {
  const words = lines.join(" ").split(" ");
  return startsRight(
    lines.map(line),
    [
      words.filter((w) => readsFromRight(w)).length,
      words.filter((w) => readsFromLeft(w)).length,
    ],
    page,
  );
};

describe("startsRight", () => {
  it.each([
    ["a colon between the two", "Microsoft Word :جمانربلا"],
    ["a full stop before the last word", ".www.example.com رظنا"],
    ["Arabic at both ends", "دقعلا John Adam Smith Junior عقو"],
    ["Hebrew at both ends", "תבייחתמ Example Trading Company Limited הרבחה"],
  ])("from the right: %s", (_, drawn) => {
    for (const page of [true, false]) expect(right([drawn], page)).toBe(true);
  });

  it.each([
    ["a colon between the two", "Company: ةراجتلل رونلا ةكرش"],
    ["English at both ends", "The رونلا ةكرش يراجتلا buyer"],
    ["a comma after the Arabic", "Dubai ضايرلا, city"],
  ])("from the left: %s", (_, drawn) => {
    for (const page of [true, false]) expect(right([drawn], page)).toBe(false);
  });

  it("with nothing to tell, a line on an Arabic page starts in Arabic", () => {
    expect(right(["Windows Server Pro ماظن"], true)).toBe(true);
    expect(right(["Windows Server Pro ماظن"], false)).toBe(false);
  });

  it("a full stop typed with a last Latin word does not turn a paragraph", () => {
    const arabic = "ةروتافلا خيرات نم اموي نيثلاث لالخ";
    expect(right([arabic, "INV-204. مقر"], true)).toBe(true);
    expect(right(["www.example.com. عقوملاو"], true)).toBe(true);
    // Nor do the ends of the lines of a paragraph that goes on.
    expect(right(["Bank ىدل Example", "دنع ميلستلا"], true)).toBe(true);
  });

  it("a sign that may be typed with its word gives way to most words", () => {
    expect(right(["Note: ةراجتلل رونلا ةكرش عم مويلا"], true)).toBe(true);
    expect(right(["Paid to the firm .رونلا ةكرش"])).toBe(false);
  });

  it("one word in the other script changes nothing", () => {
    const english = "one two three four five six seven eight nine ten more";
    expect(right([`${english} here now رونلا .Word`])).toBe(false);
    expect(right([`رونلا .Word`])).toBe(true);
    expect(right([english], true)).toBe(false);
  });
});
