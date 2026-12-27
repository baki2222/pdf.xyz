/**
 * Cells that Excel draws as the page does. What Excel makes of them was read
 * off Excel 16 through a printed PDF of each (2026-12-28).
 */
import { describe, expect, it } from "vitest";
import { markedText, readMarkedCell } from "./sheet-marks";

/** The marks as signs that can be read: > before a side, L and R. */
const shown = (text: string) =>
  text
    .replaceAll("\u2067", ">")
    .replaceAll("\u200e", "{L}")
    .replaceAll("\u200f", "{R}");
const marked = (...words: (string | [string, string])[]) =>
  shown(
    markedText(
      words.map((w) =>
        typeof w === "string"
          ? { text: w, drawn: [...w].reverse().join("") }
          : { text: w[0], drawn: w[1] },
      ),
    ),
  );

describe("markedText", () => {
  it("has the side alone where Excel draws the number as the page does", () => {
    expect(marked(["2027-01-15", "2027-01-15"], "تاريخ")).toBe(
      ">2027-01-15 تاريخ",
    );
    expect(marked("تاريخ", ["2027-01-15", "15-01-2027"])).toBe(
      ">تاريخ 2027-01-15",
    );
    expect(marked("יתרה", ["-500", "500-"])).toBe(">יתרה -500");
    expect(marked("סכום", ["-₪1,250.00", "₪1,250.00-"])).toBe(
      ">סכום -₪1,250.00",
    );
  });

  it("has marks round the signs of a number that is turned elsewhere", () => {
    // Word turns one at the start of a paragraph too.
    expect(marked(["2027-01-15", "15-01-2027"], "تاريخ")).toBe(
      ">2027{R}-{R}01{R}-{R}15 تاريخ",
    );
    // Persian digits stay from the left in Excel, whatever is before them.
    expect(marked("تلفن", ["۰۲۱-۸۸۷۷", "۸۸۷۷-۰۲۱"])).toBe(
      ">تلفن ۰۲۱{R}-{R}۸۸۷۷",
    );
  });

  it("has marks round a number that stays from the left after Arabic", () => {
    expect(marked("تاريخ", ["2027-01-15", "2027-01-15"])).toBe(
      ">تاريخ {L}2027-01-15{L}",
    );
    // CONTROL: a slash keeps it so by itself, and so does Hebrew.
    expect(marked("تاريخ", ["15/01/2027", "15/01/2027"])).toBe(
      ">تاريخ 15/01/2027",
    );
    expect(marked("תאריך", ["2027-01-15", "2027-01-15"])).toBe(
      ">תאריך 2027-01-15",
    );
  });

  it("leaves a number by itself alone, unless its sign is at the right", () => {
    expect(marked(["1,250.00", "1,250.00"])).toBe("1,250.00");
    expect(marked(["-500", "-500"])).toBe("-500");
    expect(marked(["-500", "500-"])).toBe(">-500");
    expect(marked(["+966", "966+"], ["11", "11"])).toBe(">+966 11");
  });

  it("says nothing of a line that starts at the left", () => {
    expect(markedText([{ text: "Total" }, { text: "-500" }])).toBe(
      "Total -500",
    );
  });
});

describe("readMarkedCell", () => {
  it("reads a number without its marks, and keeps its side", () => {
    expect(readMarkedCell("\u2067-500")).toEqual({
      text: "-500",
      number: { value: "-500", format: "0" },
      fromRight: true,
    });
    expect(readMarkedCell("1,250.00")).toMatchObject({
      number: { value: "1250.00" },
      fromRight: false,
    });
  });

  it("takes the side out of a text wherever the grid joined it", () => {
    expect(readMarkedCell("\u2067שלום \u2067עולם")).toEqual({
      text: "שלום עולם",
      number: null,
      fromRight: true,
    });
  });
});
