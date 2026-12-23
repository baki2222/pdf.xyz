// @vitest-environment node
import { describe, expect, it } from "vitest";
import compress from "@/lib/tools/content/compress-pdf";
import reading from "./compress-deep-kept.json";
import {
  DEEP_KEEPS,
  DEEP_KEPT_SENTENCES,
  DEEP_LOSES,
} from "./compress-deep-copy";

/**
 * Compress PDF's sentences about what the deep step keeps and loses (audit
 * compress-pdf#8), held to the reading taken in the worker image. Not run
 * against Ghostscript here: this machine has none. `pnpm worker:compress-kept`
 * takes the reading again.
 */
type Reading = typeof reading.before;
type Key = Exclude<keyof Reading, "bytes" | "words">;

/** The readings each name on the page stands for. */
const STANDS_FOR: Record<
  (typeof DEEP_KEEPS)[number] | (typeof DEEP_LOSES)[number],
  Key[]
> = {
  links: ["webLinks", "pageLinks"],
  bookmarks: ["bookmarks"],
  comments: ["comments"],
  attachments: ["attachments"],
  "page sizes": ["boxes"],
  "title and author": ["title", "author"],
  "fillable fields": ["formFields"],
  "accessibility tags": ["tagged"],
  layers: ["layers"],
};
/** Measured and not said on the page: all of them were kept, but one. */
const UNSAID: Key[] = [
  "subject",
  "keywords",
  "xmp",
  "pageLabels",
  "language", // goes with the tags
];

const empty = (value: unknown) =>
  value === null ||
  value === false ||
  value === 0 ||
  (typeof value === "object" && Object.keys(value as object).length === 0);
const before = reading.before as Record<Key, unknown>;
const after = reading.after as Record<Key, unknown>;

describe("what the deep compression step keeps", () => {
  it("measured a file that had every one of them", () => {
    for (const key of [...Object.values(STANDS_FOR).flat(), ...UNSAID])
      expect(empty(before[key]), key).toBe(false);
  });

  it("says kept only of what came back the same", () => {
    for (const name of DEEP_KEEPS)
      for (const key of STANDS_FOR[name])
        expect(after[key], `${name}: ${key}`).toEqual(before[key]);
  });

  it("says removed only of what is gone", () => {
    for (const name of DEEP_LOSES)
      for (const key of STANDS_FOR[name])
        expect(empty(after[key]), `${name}: ${key}`).toBe(true);
  });

  /**
   * Until 2026-12-23 the page promised that typed words stay, from a fixture
   * whose every field was drawn. A field whose value is stored and not drawn
   * (`NeedAppearances`) reads fine in the upload and is gone for good after.
   */
  it("says a typed answer usually stays and can be lost: both were measured", () => {
    const fields = reading.before.formFields;
    const drawn = fields["kept.name"];
    const undrawn = fields["kept.undrawn"];
    expect(reading.before.words).toContain(drawn);
    expect(reading.before.words).toContain(undrawn);
    expect(reading.after.words).toContain(drawn);
    expect(reading.after.words).not.toContain(undrawn);
    // "✓" is poppler's own drawing of the ticked box in the upload; the
    // result keeps the box's drawn tick, which is a line and not a word.
    expect(
      reading.before.words.filter((w) => !reading.after.words.includes(w)),
    ).toEqual(["✓", undrawn]);
    expect(DEEP_KEPT_SENTENCES).toMatch(/typed in a field usually stays/);
    expect(DEEP_KEPT_SENTENCES).toMatch(/that answer is lost/);
    expect(DEEP_KEPT_SENTENCES).toMatch(/Keep your original/);
  });

  it("names every loss, and accounts for every reading", () => {
    const said = Object.values(STANDS_FOR).flat();
    expect([...said, ...UNSAID].sort()).toEqual(
      (Object.keys(before) as (Key | "bytes" | "words")[])
        .filter((k) => k !== "bytes" && k !== "words")
        .sort(),
    );
    const lost = (Object.keys(before) as Key[]).filter(
      (k) => !empty(before[k]) && empty(after[k]),
    );
    const removed = DEEP_LOSES.flatMap((name) => STANDS_FOR[name]);
    expect(lost.sort()).toEqual([...removed, "language"].sort());
  });

  it("is said on the tool page", () => {
    for (const name of [...DEEP_KEEPS, ...DEEP_LOSES])
      expect(DEEP_KEPT_SENTENCES).toContain(name);
    const page = compress.faqs.map((faq) => faq.a).join(" ");
    expect(page).toContain(DEEP_KEPT_SENTENCES);
  });
});
