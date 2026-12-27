import { expect, it } from "vitest";
import { isPartMissing } from "./part-missing";
import { namedLettersOf } from "./shaped-text";

/**
 * The part that reads the named letters is loaded when a page needs it. If it
 * does not arrive, a page must not go on as if it had no such letters: Redact
 * would say "No matches" for a word that stands there.
 */
const LETTERS = [{ str: "\0" }];
const pageWith = (...marks: { type: string }[]) => ({
  getTextContent: async () => ({ items: [...marks, ...LETTERS] }),
});
const page = pageWith({ type: "endMarkedContent" });
/** The part, and how often it was asked for. */
function part(ready: () => Promise<unknown> = async () => {}) {
  const counted = {
    asked: 0,
    loadPart: async () => {
      counted.asked++;
      return {
        loadNamedLettersParts: ready as () => Promise<never>,
        namedLettersReader: () => async () => null,
      };
    },
  };
  return counted;
}

it("a part that does not arrive is an error, and the next page asks again", async () => {
  let arrives = false;
  let asked = 0;
  const read = namedLettersOf(new Uint8Array(), {
    loadPart: async () => {
      asked++;
      if (!arrives) throw new Error("offline");
      return part().loadPart();
    },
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

it("so is one that this part needs itself, such as the parser", async () => {
  let arrives = false;
  const needed = part(async () => {
    if (!arrives) throw new Error("offline");
  });
  const read = namedLettersOf(new Uint8Array(), needed);
  const failed = await read(page, 1, LETTERS).catch((err: unknown) => err);
  expect(isPartMissing(failed)).toBe(true);
  arrives = true;
  expect(await read(page, 1, LETTERS)).toBeNull();
  expect(needed.asked).toBe(2);
});

it("a page without marks loads it for a sign over a letter, or for Redact", async () => {
  const bare = pageWith();
  const asked = async (items: { str: string }[], everyPage?: boolean) => {
    const counted = part();
    await namedLettersOf(new Uint8Array(), { ...counted, everyPage })(
      bare,
      1,
      items,
    );
    return counted.asked;
  };
  expect(await asked([{ str: "কখগ" }])).toBe(0);
  expect(await asked([{ str: "কু" }])).toBe(1);
  expect(await asked([{ str: "কখগ" }], true)).toBe(1);
  expect(await asked([{ str: "Plain" }], true)).toBe(0);
});

it("a page with an accent apart loads it only where a mark has a name", async () => {
  const asked = async (str: string, type: string) => {
    const counted = part();
    const read = namedLettersOf(new Uint8Array(), counted);
    await read(pageWith({ type }), 1, [{ str }]);
    return counted.asked;
  };
  const NAMING = "beginMarkedContentProps";
  expect(await asked("e\u0301", NAMING)).toBe(1);
  expect(await asked("\u0163", NAMING)).toBe(1);
  // Every tagged page has these, and most programs name no letter in them.
  expect(await asked("e\u0301", "beginMarkedContent")).toBe(0);
  // A Cyrillic schwa is known by its word.
  expect(await asked("\u0436\u0259", "beginMarkedContent")).toBe(1);
  for (const str of [
    "Plain",
    "caf\u00e9 \ufb01n 5 \u00b5m",
    "\u0436",
    "m\u0259n",
  ])
    expect(await asked(str, NAMING), str).toBe(0);
});
