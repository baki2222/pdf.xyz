// @vitest-environment node
/**
 * The hand-written scans of 2026-12-23 against the regular expressions they
 * replaced: the same answer on every text, ordinary or broken. The expressions
 * are kept here, on texts too short for them to be slow
 * (`src/tests/hostile/parse-cost.test.ts` is the guard on that).
 */
import { describe, expect, it } from "vitest";
import { CdpConnection } from "./cdp";
import { htmlDocumentContentType } from "./charset";
import { cssHasPrintRules } from "./print-css";
import { selfClosingTags } from "./self-closing";

/** The same made-up texts at every run: `pieces` in a random order. */
function* texts(pieces: readonly string[], count: number, longest: number) {
  let seed = 20261223;
  const random = (below: number) =>
    (seed = (seed * 48271) % 2147483647) % below;
  for (let i = 0; i < count; i++)
    yield Array.from(
      { length: 1 + random(longest) },
      () => pieces[random(pieces.length)]!,
    ).join("");
}

describe("self-closing tags", () => {
  const OLD =
    /<([a-zA-Z][\w:.-]*)((?:\s+[^\s>"'/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>]+))?)*)\s*\/>/g;

  it("are the ones the expression found", () => {
    let found = 0;
    const pieces =
      '<a|<br|<x:b| a| b=1| c="q>"| d=\'r\'| e= f| =|/|//|>|/>| |\n|"|\'|<|t| h=/x/| i="|é'.split(
        "|",
      );
    for (const text of texts(pieces, 6_000, 14)) {
      const old = [...text.matchAll(OLD)].map((m) => ({
        name: m[1],
        attrsEnd: m.index + 1 + m[1]!.length + m[2]!.length,
        end: m.index + m[0].length,
      }));
      expect([...selfClosingTags(text)], text).toEqual(old);
      found += old.length;
    }
    expect(found).toBeGreaterThan(300);
  });
});

describe("a page's charset", () => {
  it("is the one its own meta names, however the tag is written", () => {
    const type = (html: string) =>
      htmlDocumentContentType(new TextEncoder().encode(html));
    for (const tag of [
      "<meta charset=iso-8859-1>",
      '<META CHARSET="iso-8859-1" />',
      "<meta name=x / charset='iso-8859-1'>",
      "<meta a=//  charset = iso-8859-1 >",
      '<meta http-equiv=content-type content="text/html; charset=iso-8859-1">',
    ])
      expect(type(tag), tag).toBe(type("<meta charset=iso-8859-1>"));
    expect(type("<meta charset=iso-8859-1>")).not.toBe(type("<p>"));
    // Never closed: no tag, so nothing it says counts.
    expect(type("<meta charset=iso-8859-1")).toBe(type("<p>"));
  });
});

describe("a sheet's rules for print", () => {
  const COMMENT = /\/\*[\s\S]*?\*\//g;
  const PAPER = /@page\b|@import[^;]*\bprint\b/i;
  const MEDIA = /@media([^{;]*)\{/gi;
  const SIZING = /(?:^|[;{\s])width\s*:/i;
  /** The old reading, with one sizing word instead of the module's list. */
  const old = (text: string) => {
    const css = text.replace(COMMENT, "");
    if (PAPER.test(css)) return true;
    return [...css.matchAll(MEDIA)].some((m) => {
      if (!/\bprint\b/i.test(m[1]!) || /\bnot\b/i.test(m[1]!)) return false;
      let depth = 0;
      const open = m.index + m[0].length - 1;
      let end = css.length;
      for (let i = open; i < css.length; i++)
        if (css[i] === "{") depth++;
        else if (css[i] === "}" && --depth === 0) {
          end = i;
          break;
        }
      return SIZING.test(css.slice(open + 1, end));
    });
  };

  it("are found where the expressions found them", () => {
    const pieces =
      "@page|@import |@import url(x) print;|@media |@media print{|@media not print{|@media screen{|print |not |;|{|}|/*|*/|width:1px;|a{| width : 2in|x|@pagex| ".split(
        "|",
      );
    const counts = [0, 0];
    for (const text of texts(pieces, 6_000, 12)) {
      const answer = cssHasPrintRules(text);
      expect(answer, text).toBe(old(text));
      counts[Number(answer)]! += 1;
    }
    expect(Math.min(...counts)).toBeGreaterThan(500);
  });
});

describe("the browser's messages", () => {
  it("are the same wherever the pipe cuts them", () => {
    const sent = ["Page.a", "Page.bé漢", "Page.c"].map((method) =>
      JSON.stringify({ method, params: { text: "é漢" } }),
    );
    const wire = Buffer.from(sent.map((m) => `${m}\0`).join(""), "utf8");
    for (let size = 1; size <= wire.length; size++) {
      let arrived: (chunk: Buffer) => void = () => {};
      const cdp = new CdpConnection({
        write: () => {},
        onData: (listener: (chunk: Buffer) => void) => (arrived = listener),
        onClose: () => {},
      } as unknown as ConstructorParameters<typeof CdpConnection>[0]);
      const heard: string[] = [];
      cdp.on((event) => heard.push(JSON.stringify(event)));
      for (let at = 0; at < wire.length; at += size)
        arrived(wire.subarray(at, at + size));
      expect(heard, `pieces of ${size}`).toEqual(sent);
    }
  });
});
