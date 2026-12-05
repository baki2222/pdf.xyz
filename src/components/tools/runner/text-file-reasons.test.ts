// @vitest-environment node
/**
 * Review of lane w4 (2026-11-29): a file refused BY NAME was told it "isn't a
 * plain text file", which is false of paper.tex or fix.diff, plain ASCII
 * text whose extension the gate simply does not list. The refusal now says
 * what is true of every file refused by name: Text to PDF does not open that
 * extension. Only a name with no extension (refused by its declared type)
 * keeps the old sentence, which is then true.
 */
import { describe, expect, it } from "vitest";
import { textNameVerdict } from "@/lib/text/plain-text-gate";
import { notTextReason } from "./text-file-reasons";

/** Text files whose extension the gate does not list, and true binaries. */
const REFUSED_BY_NAME = ["paper.tex", "fix.diff", "PHOTO.JPG", "notes.xyz"];

describe("Text to PDF's refusal by name says only what is true of the file", () => {
  it("every sample is refused by name (health)", () => {
    for (const name of REFUSED_BY_NAME)
      expect(textNameVerdict({ name }), name).toBe("other");
  });

  it("names the extension it does not open, with the name and on a batch row", () => {
    expect(notTextReason("paper.tex")).toBe(
      'Text to PDF doesn\'t open .tex files, so "paper.tex" was not opened. Choose a text file, such as .txt, .log, .csv or .md.',
    );
    expect(notTextReason("PHOTO.JPG", { row: true })).toBe(
      "Text to PDF doesn't open .jpg files. Choose a text file, such as .txt, .log, .csv or .md.",
    );
  });

  it("never tells a file refused by its extension that it is not text", () => {
    for (const name of REFUSED_BY_NAME)
      for (const row of [false, true])
        expect(notTextReason(name, { row }), name).not.toMatch(
          /isn't a plain text file/,
        );
  });

  it("a name with no extension, refused by its declared type, is told it is not plain text", () => {
    expect(textNameVerdict({ name: "scan", type: "image/png" })).toBe("other");
    expect(notTextReason("scan")).toBe(
      '"scan" isn\'t a plain text file. Choose a text file, such as .txt, .log, .csv or .md.',
    );
    expect(notTextReason("scan", { row: true })).toBe(
      "It isn't a plain text file. Choose a text file, such as .txt, .log, .csv or .md.",
    );
  });
});
