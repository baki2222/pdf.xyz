// @native-canvas
import { describe, expect, it } from "vitest";
import {
  findOn,
  hebrew,
  lettersOf,
  redactPage,
  removeFound,
} from "@/tests/redact-page";
import type { RemovalBox } from "./redact-remove";

/**
 * The check after a removal reads what is left as a line, not as a heap of
 * letters: one that stayed is not made up for by another that went.
 */

/** Boxes at the cells of these letters of the line, by their place in it. */
async function boxesAt(line: string, places: readonly number[]) {
  const { StandardFonts, PDFDocument } = await import("pdf-lib");
  const font = await (
    await PDFDocument.create()
  ).embedFont(StandardFonts.Helvetica);
  const x = (n: number) => 20 + font.widthOfTextAtSize(line.slice(0, n), 20);
  return places.map((n): RemovalBox => {
    const [from, to] = [x(n), x(n + 1)];
    return {
      page: 1,
      x: from + 0.3,
      y: 45,
      width: to - from - 0.6,
      height: 20,
    };
  });
}
const draw = (line: string) =>
  redactPage(`BT /F 20 Tf 20 50 Td (${line}) Tj ET`);

describe("the letters left after a removal", () => {
  it.each([
    // What is looked for, and the letters that are taken instead of it.
    ["Bill Ball", "Bill", [0, 1, 2, 8]],
    ["Ball Bill", "Bill", [3, 5, 6, 7]],
    ["4111 4112", "4112", [0, 6, 7, 8]],
  ])(
    "in “%s”, “%s” is not gone while one is left",
    async (line, query, places) => {
      const bytes = await draw(line);
      const matches = await findOn(bytes, query);
      expect(matches).toHaveLength(1);
      await expect(
        removeFound(bytes, matches, await boxesAt(line, places)),
      ).rejects.toThrow(/is still in the text of page 1/);
    },
  );

  it("the same letter elsewhere on the line does not stand in for it", async () => {
    const line = "7 and 7";
    const bytes = await draw(line);
    for (const [chosen, taken] of [
      [0, 6],
      [1, 0],
    ] as const) {
      const match = (await findOn(bytes, "7"))[chosen]!;
      await expect(
        removeFound(bytes, [match], await boxesAt(line, [taken])),
      ).rejects.toThrow(/“7” of “7” is still in the text of page 1/);
    }
  });

  it("nor where the letters of the line could not be placed", async () => {
    const line = "abca";
    const bytes = await redactPage(`BT /H 20 Tf 20 50 Td (${line}) Tj ET`, {
      resources: hebrew,
    });
    // Read from the right, the first of the two is the one drawn last.
    const [match] = await findOn(bytes, "\u05d0");
    expect(match!.wide).toBe(true);
    await expect(
      removeFound(bytes, [match!], await boxesAt(line, [0])),
    ).rejects.toThrow(/is still in the text of page 1/);
    await removeFound(bytes, [match!], await boxesAt(line, [3]));
  });

  it("more than the match may go", async () => {
    const line = "Bill Ball";
    const bytes = await draw(line);
    const matches = await findOn(bytes, "Bill");
    const out = await removeFound(
      bytes,
      matches,
      await boxesAt(line, [0, 1, 2, 3, 8]),
    );
    expect(await lettersOf(out.bytes)).toBe("Bal");
  });
});
