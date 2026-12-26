import { expect, it } from "vitest";
import { isPartMissing } from "./part-missing";
import { namedLettersOf } from "./shaped-text";

/**
 * The part that reads the named letters is loaded when a page needs it. If it
 * does not arrive, a page must not go on as if it had no such letters: Redact
 * would say "No matches" for a word that stands there.
 */
const LETTERS = [{ str: "\0" }];
const page = { getTextContent: async () => ({ items: LETTERS }) };

it("a part that does not arrive is an error, and the next page asks again", async () => {
  let arrives = false;
  let asked = 0;
  const read = namedLettersOf(new Uint8Array(), async () => {
    asked++;
    if (!arrives) throw new Error("offline");
    return { namedLettersReader: () => async () => null };
  });
  // A page without such letters does not ask for it.
  expect(await read(page, 1, [{ str: "Plain" }])).toBeNull();
  expect(asked).toBe(0);
  const failed = await read(page, 1, LETTERS).catch((err: unknown) => err);
  expect(isPartMissing(failed)).toBe(true);

  arrives = true;
  expect(await read(page, 1, LETTERS)).toBeNull();
  expect(asked).toBe(2);
});
