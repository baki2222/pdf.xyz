// @vitest-environment node
/**
 * Audit wave 2 epub-to-pdf#2: the pieces `./anchors` adds before Chromium
 * prints, without Chromium (the real render is `anchors.chromium.test.ts`).
 */
import { describe, expect, it } from "vitest";
import { anchorTargets, withAnchorLinks } from "./anchors";
import { epubAnchorBook } from "./anchor-proof";
import { fragmentOf, openEpub } from "./package";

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
  });
});

describe("anchorTargets: what other files and the contents point at", () => {
  it("finds the cross-file note and the contents' heading, per chapter file", async () => {
    const targets = anchorTargets(await book());
    expect(
      Object.fromEntries([...targets].map(([p, s]) => [p, [...s]])),
    ).toEqual({
      "OEBPS/notes.xhtml": ["n9"],
      "OEBPS/deep.xhtml": ["deep"],
    });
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
