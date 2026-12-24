// @native-canvas
import { describe, expect, it } from "vitest";
import {
  findOn,
  lettersOf,
  redactPage,
  removeFound,
} from "@/tests/redact-page";
import { getRedactPageSizes, redactPdf } from "./redact";
import { redactPdfByRemoval } from "./redact-remove";
import type { RasterPage } from "./render";

/**
 * A page may say that its unit is larger than a point (/UserUnit). Its size, a
 * box somebody types and a box from Find are all in the points that are shown,
 * for both ways of redacting.
 */
const page = (UserUnit: number, Rotate = 0) =>
  redactPage("BT /F 14 Tf 40 300 Td (Patient Hill) Tj 300 50 Td (Last) Tj ET", {
    size: [400, 400],
    page: { UserUnit, Rotate },
  });

describe.each([
  [2, 0],
  [2, 90],
  [0.5, 270],
  [1, 0],
])("a page with a unit of %d, turned by %i", (unit, turn) => {
  it("shows its size in points, and Find's box is in them", async () => {
    const plain = (await findOn(await page(1, turn), "Hill"))[0]!.rects[0]!;
    const bytes = await page(unit, turn);
    expect(await getRedactPageSizes(bytes)).toEqual([
      { width: 400 * unit, height: 400 * unit },
    ]);
    const [match] = await findOn(bytes, "Hill");
    const [rect] = match!.rects;
    for (const key of ["x", "y", "width", "height"] as const)
      expect(rect![key]).toBeCloseTo(plain[key] * unit, 1);
  });

  it("Find's box takes the word, and only the word", async () => {
    const bytes = await page(unit, turn);
    const out = await removeFound(bytes, await findOn(bytes, "Hill"));
    expect(await lettersOf(out.bytes)).toBe("PatientLast");
  });

  it("a box typed by hand is at the same place in both ways", async () => {
    const bytes = await page(unit, turn);
    const [match] = await findOn(bytes, "Last");
    const { page: n, x, y, width, height } = match!.rects[0]!;
    const typed = { page: n, x, y, width, height };
    const removed = await redactPdfByRemoval(
      bytes,
      { rects: [typed] },
      { decodeJpeg: null },
    );
    expect(await lettersOf(removed.bytes)).toBe("PatientHill");

    let painted: number[] = [];
    await redactPdf(bytes, { rects: [typed] }, async (_, options) => {
      const canvas = {
        width: 400,
        height: 400,
        getContext: () => ({
          fillStyle: "",
          fillRect: (...at: number[]) => (painted = at),
        }),
      };
      options.onCanvas?.(
        canvas as unknown as HTMLCanvasElement,
        {
          index: 0,
          width: 400,
          height: 400,
          pageWidth: 400 * unit,
          pageHeight: 400 * unit,
        } as Parameters<NonNullable<typeof options.onCanvas>>[1],
      );
      return [] as RasterPage[];
    }).catch(() => {}); // Nothing was drawn, so no file is made.
    const share = (v: number) => v / unit;
    expect(painted[0]!).toBeCloseTo(share(x), -1);
    expect(painted[1]!).toBeCloseTo(400 - share(y + height), -1);
  });
});

it("a page shown at 800 by 800 takes a box at 700 by 700", async () => {
  const bytes = await page(2);
  const out = await redactPdfByRemoval(
    bytes,
    { rects: [{ page: 1, x: 640, y: 690, width: 120, height: 50 }] },
    { decodeJpeg: null },
  );
  expect(await lettersOf(out.bytes)).toBe("PatientHill");
});
