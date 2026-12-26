import { describe, expect, it } from "vitest";
import {
  breaksAsDrawn,
  changedPart,
  cleanText,
  layoutParagraph,
  ownWidth,
  type ParagraphText,
} from "./paragraph-layout";

/** A paragraph in a face whose letters are all ten points wide. */
function paragraph(
  lines: string[],
  joints: string[] = [],
  chars = "abcdefghijklmnopqrstuvwxyzT .,-",
): ParagraphText {
  const read = lines.map((text, i) => ({
    text,
    joint: i < lines.length - 1 ? (joints[i] ?? " ") : "",
    width: text.length * 10,
    down: i * 14,
  }));
  return {
    text: read.map((l) => l.text + l.joint).join(""),
    lines: read,
    leading: 14,
    width: Math.max(...read.map((l) => l.width)),
    advances: new Map([...chars].map((ch) => [ch, 10])),
    pairs: new Map(),
    spacing: 0,
  };
}

const FOX = paragraph([
  "The quick brown fox",
  "jumps over the lazy",
  "dog and goes on.",
]);

describe("unchanged words", () => {
  it("break where the page breaks them", () => {
    expect(breaksAsDrawn(FOX)).toBe(true);
    // "a" would have fitted on the first line: somebody ended it by hand.
    expect(breaksAsDrawn(paragraph(["The quick", "a brown fox jumps"]))).toBe(
      false,
    );
  });

  it("break after a hyphen the page broke at, with no space put in", () => {
    const p = paragraph(["The long-", "standing dog", "goes on."], [""]);
    expect(p.text).toBe("The long-standing dog goes on.");
    expect(breaksAsDrawn({ ...p, width: 120 })).toBe(true);
  });

  it("write nothing", () => {
    const { kept, written, lines } = layoutParagraph(FOX, FOX.text);
    expect([kept, written]).toEqual([3, []]);
    expect(lines).toEqual(FOX.lines.map((l) => l.text));
  });
});

describe("changed words", () => {
  const laid = (text: string, p = FOX) => {
    const { kept, written, lines } = layoutParagraph(p, text);
    return { kept, lines, downs: written.map((l) => l.down) };
  };

  it("leave every line above the first changed one", () => {
    expect(laid("The quick brown fox jumps over the sleepy dog.")).toEqual({
      kept: 1,
      lines: ["The quick brown fox", "jumps over the", "sleepy dog."],
      downs: [14, 28],
    });
  });

  it("go up when the first of them now fits on the line above", () => {
    expect(laid("The quick brown fox jumps over the red dog.").kept).toBe(1);
    const p = paragraph(["a bb cc", "dddddd ee"]);
    expect(laid("a bb cc d ee", p)).toEqual({
      kept: 0,
      lines: ["a bb cc d", "ee"],
      downs: [0, 14],
    });
  });

  it("go on under the last line, one leading apart", () => {
    const { kept, lines, downs } = laid(
      `${FOX.text} and then it sleeps the whole of the day.`,
    );
    expect(kept).toBe(2);
    expect(lines).toHaveLength(6);
    expect(downs).toEqual([28, 42, 56, 70]);
    expect(lines.join(" ")).toBe(
      `${FOX.text} and then it sleeps the whole of the day.`,
    );
  });

  it("may be fewer, or none", () => {
    expect(laid("The quick brown fox").lines).toEqual(["The quick brown fox"]);
    expect(laid("The quick brown fox").kept).toBe(1);
    expect(laid(" \n ")).toEqual({ kept: 0, lines: [], downs: [] });
  });

  it("start a line of their own after Enter", () => {
    expect(laid(`${FOX.text}\n\nthe end`)).toEqual({
      kept: 3,
      lines: [...FOX.lines.map((l) => l.text), "", "the end"],
      downs: [42, 56],
    });
  });

  it("are cut where one word is wider than the paragraph", () => {
    const { lines } = laid("abcdefghijklmnopqrstuvwxyz");
    expect(lines).toEqual(["abcdefghijklmnopqrs", "tuvwxyz"]);
  });

  it("never pass the drawn right edge", () => {
    const words = "over the lazy fox and a dog that jumps quick brown on ";
    for (let cut = 1; cut < words.length; cut++) {
      const text = `The ${words.slice(cut)}${words.repeat(2)}`;
      for (const line of layoutParagraph(FOX, text).written)
        expect(line.text.length * 10).toBeLessThanOrEqual(FOX.width);
    }
  });

  it("in another face are measured in that face", () => {
    const text = "The quick brown fox jumps over 100 dogs.";
    expect(changedPart(FOX, text)).toEqual({
      kept: 1,
      rest: "jumps over 100 dogs.",
    });
    const wide = (s: string) => s.length * 14;
    const { written } = layoutParagraph(FOX, text, wide);
    expect(written.map((l) => l.text)).toEqual(["jumps over", "100 dogs."]);
  });
});

it("measures with the spacing the page gives each pair", () => {
  const widthOf = ownWidth({
    advances: new Map([
      ["A", 7],
      ["V", 7],
      ["x", 5],
    ]),
    pairs: new Map([["AV", -1]]),
    spacing: 0.5,
  });
  expect(widthOf("AVx")).toBeCloseTo(7 - 1 + 7 + 0.5 + 5);
  expect(widthOf("é")).toBeNaN();
});

it("lays out what a visitor can type or paste", () => {
  const bell = String.fromCharCode(7);
  // Words copied from a web page. The file would have hyphens for these.
  expect(cleanText("co\u00adoperate self-made")).toBe("cooperate self-made");
  expect(cleanText(`a\r\nb\tc${bell}d \n\n`)).toBe("a\nb cd");
});
