// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  findAll,
  findFirst,
  findOutermost,
  parseXml,
  textOf,
  textsIn,
  type XmlElement,
} from "./xml";

const attrs = (tag: string) =>
  (parseXml(tag).children[0] as XmlElement | undefined)?.attrs;

describe("reading a package's XML", () => {
  it.each([
    ["both quotes", `<a b="1" c='2'/>`, { b: "1", c: "2" }],
    ["space round the sign", "<a b = '1'/>", { b: "1" }],
    ["a prefix, under both names", '<a x:b="1"/>', { "x:b": "1", b: "1" }],
    ["entities", '<a b="1 &amp; 2"/>', { b: "1 & 2" }],
    ["a name with no value before one with", "<a c b='1'/>", { b: "1" }],
    ["a value with no quotes", "<a c=d b='1'/>", { b: "1" }],
    ["the other quote inside", `<a b='"' c="'"/>`, { b: '"', c: "'" }],
  ])("reads attributes with %s", (_, tag, expected) => {
    expect(attrs(tag)).toEqual(expected);
  });

  it("ignores an end tag nothing opened, and closes what one skips", () => {
    const root = parseXml("<a><b>1</z></a></b><c>2</c>");
    expect(root.children.map((c) => (c as XmlElement).name)).toEqual([
      "a",
      "c",
    ]);
    expect(textOf(root)).toBe("12");
  });

  it("finds elements in document order, the outermost ones when asked", () => {
    const root = parseXml('<b i="1"><b i="2"/></b><c><b i="3"/></c>');
    const ids = (found: XmlElement[]) => found.map((e) => e.attrs.i);
    expect(ids(findAll(root, "b"))).toEqual(["1", "2", "3"]);
    expect(ids(findOutermost(root, "b"))).toEqual(["1", "3"]);
    expect(findFirst(root, "b")?.attrs.i).toBe("1");
    expect(findFirst(root, "z")).toBeUndefined();
  });

  it("reads the text of every element of a name as one at a time does, cut to length", () => {
    const root = parseXml(
      "<b> one <b>two</b> <a> <b/>&#32; </a><c>three<b> </b></c>\n<b>four  five</b></b><a>six</a><b>seven</b>",
    );
    const whole = findAll(root, "b").map((el) => ({ el, text: textOf(el) }));
    expect(whole.map((w) => w.text)).toEqual([
      "one two three four five",
      "two",
      "",
      "",
      "four five",
      "seven",
    ]);
    expect(textsIn(root, "b", 1_000)).toEqual(whole);
    for (const max of [1, 3, 4, 5, 10])
      expect(textsIn(root, "b", max)).toEqual(
        whole.map(({ el, text }) => ({ el, text: text.slice(0, max) })),
      );
  });

  it("reads elements nested as deep as a file can hold them", () => {
    // Until 2026-12-23 the call stack ran out at some ten thousand.
    const deep = 200_000;
    const root = parseXml(`${"<a>".repeat(deep)}text`);
    expect(findAll(root, "a")).toHaveLength(deep);
    expect(textOf(root)).toBe("text");
  });
});
