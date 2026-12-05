// @vitest-environment node
/**
 * Audit wave 2 epub-to-pdf#2: the pieces `./anchors` adds before Chromium
 * prints, without Chromium (the real render is `anchors.chromium.test.ts`).
 */
import { describe, expect, it } from "vitest";
import {
  MAX_ANCHOR_TARGETS,
  anchorTargets,
  destinationLookup,
  withAnchorLinks,
} from "./anchors";
import { EPUB_ANCHOR_NON_ASCII_IDS, epubAnchorBook } from "./anchor-proof";
import { chapterUrl, fragmentOf, openEpub, type EpubBook } from "./package";

async function book() {
  const opened = openEpub(await epubAnchorBook());
  if (!opened.ok) throw new Error(opened.refusal.kind);
  return opened.book;
}

describe("fragmentOf", () => {
  it("is the part after #, as written, or null", () => {
    expect(fragmentOf("notes.xhtml#n9")).toBe("n9");
    expect(fragmentOf("a.xhtml?x=1#sec%201")).toBe("sec%201");
    expect(fragmentOf("a.xhtml")).toBeNull();
    expect(fragmentOf("a.xhtml#")).toBeNull();
  });
});

describe("the contents keeps its entries' fragments", () => {
  it("an entry into a heading carries it; whole-chapter entries do not", async () => {
    const b = await book();
    expect(b.toc.map((e) => [e.title, e.fragment ?? null])).toEqual([
      ["Opening", null],
      ["The deep heading", "deep"],
      ["Notes", null],
    ]);
    // A nested entry whose id the nav writes raw and non-ASCII keeps it raw.
    expect(
      b.toc[2]!.children.map((e) => [e.title, e.fragment ?? null]),
    ).toEqual([["The raw note", EPUB_ANCHOR_NON_ASCII_IDS.raw]]);
  });
});

describe("anchorTargets: what other files and the contents point at", () => {
  it("finds the cross-file note and the contents' heading, per chapter file", async () => {
    const targets = anchorTargets(await book());
    expect(
      Object.fromEntries([...targets].map(([p, s]) => [p, [...s]])),
    ).toEqual({
      "OEBPS/notes.xhtml": [
        "n9",
        encodeURIComponent(EPUB_ANCHOR_NON_ASCII_IDS.encoded),
        EPUB_ANCHOR_NON_ASCII_IDS.raw,
      ],
      "OEBPS/deep.xhtml": ["deep"],
    });
  });

  it(`gives at most MAX_ANCHOR_TARGETS (${MAX_ANCHOR_TARGETS}) fragments a hidden link, book-wide`, () => {
    // Review finding 10 (2026-11-29): the cap is what the FAQ's stated
    // limit rests on; one past it is left out, and the cap itself is kept.
    const links = Array.from(
      { length: MAX_ANCHOR_TARGETS + 1 },
      (_, k) => `<a href="b.xhtml#n${k}">${k}</a>`,
    ).join("");
    const bodies: Record<string, string> = {
      [chapterUrl("a.xhtml")]: `<html><body>${links}</body></html>`,
      [chapterUrl("b.xhtml")]: "<html><body></body></html>",
    };
    const book = {
      chapters: [{ path: "a.xhtml" }, { path: "b.xhtml" }],
      toc: [],
      serve: (url: string) =>
        bodies[url] === undefined
          ? null
          : {
              body: new TextEncoder().encode(bodies[url]),
              contentType: "application/xhtml+xml",
            },
    } as unknown as EpubBook;
    const got = anchorTargets(book).get("b.xhtml");
    // Health: the stand-in book is read at all.
    expect(got?.has("n0")).toBe(true);
    expect(got?.size).toBe(MAX_ANCHOR_TARGETS);
    expect(got?.has(`n${MAX_ANCHOR_TARGETS - 1}`)).toBe(true);
    expect(got?.has(`n${MAX_ANCHOR_TARGETS}`)).toBe(false);
  });

  it("the page's FAQ states the same cap, and what happens past it", async () => {
    const content = (await import("@/lib/tools/content/epub-to-pdf")).default;
    const faq = JSON.stringify(content);
    expect(faq).toContain(
      `up to ${MAX_ANCHOR_TARGETS.toLocaleString("en-US")} notes and headings in one book; past that, a link or bookmark opens the start of the chapter it points into`,
    );
  }, 30_000);
});

describe("destinationLookup: a fragment matches however either side spells it", () => {
  // Review finding 1 (2026-11-29): Chromium names the destination by the
  // percent-encoded fragment; a contents entry keeps the raw id.
  const dest = (n: number) => ({ n }) as never;
  const id = EPUB_ANCHOR_NON_ASCII_IDS.raw;
  const encoded = encodeURIComponent(id);

  it("a raw id finds the destination Chromium named encoded, and the other way round", () => {
    expect(destinationLookup(new Map([[encoded, dest(1)]]))(id)).toEqual(
      dest(1),
    );
    expect(destinationLookup(new Map([[id, dest(2)]]))(encoded)).toEqual(
      dest(2),
    );
  });

  it("an exact match wins, an unknown id finds nothing, and a malformed escape is kept as written", () => {
    const look = destinationLookup(
      new Map([
        ["n9", dest(1)],
        ["bad%E0", dest(2)],
      ]),
    );
    expect(look("n9")).toEqual(dest(1));
    expect(look("bad%E0")).toEqual(dest(2));
    expect(look("n10")).toBeUndefined();
  });
});

describe("withAnchorLinks", () => {
  const page = new TextEncoder().encode(
    '<html><body><p id="n9">x</p></body></html>',
  );
  const text = (b: Uint8Array) => new TextDecoder().decode(b);

  it("adds one hidden in-document link per fragment just before </body>", () => {
    const out = text(withAnchorLinks(page, new Set(["n9", 'a"b&c'])));
    expect(out).toContain(
      '<div hidden="hidden" aria-hidden="true"><a href="#n9"></a><a href="#a&quot;b&amp;c"></a></div></body>',
    );
    expect(out.startsWith('<html><body><p id="n9">x</p>')).toBe(true);
  });

  it("leaves the bytes alone with no fragments (positive control: the old path is byte for byte)", () => {
    expect(withAnchorLinks(page, new Set())).toBe(page);
    expect(withAnchorLinks(page, undefined)).toBe(page);
  });
});
