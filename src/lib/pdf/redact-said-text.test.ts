// @native-canvas
import {
  type PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRef,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  everythingIn,
  findOn,
  lettersOf,
  redactPage,
  removeFound,
} from "@/tests/redact-page";

/**
 * A PDF may say in words what a piece of its text is: /ActualText, /Alt and /E,
 * beside the letters or in the structure tree. What is said about letters that
 * are removed goes with them, and what is said about other text stays.
 */

const hex = (text: string) =>
  `FEFF${[...text].map((c) => c.charCodeAt(0).toString(16).padStart(4, "0")).join("")}`.toUpperCase();
const at = (x: number, text: string) =>
  `BT /F 12 Tf ${x} 50 Td (${text}) Tj ET`;
const KEYS = ["ActualText", "Alt", "E"];
/** `(text)` and `<hex>`, as a file may hold it. */
const says = (all: string, text: string) =>
  all.includes(`(${text})`) || all.toUpperCase().includes(`<${hex(text)}>`);

const remove = async (bytes: Uint8Array, query = "Hill") => {
  const out = await removeFound(bytes, await findOn(bytes, query));
  return { bytes: out.bytes, all: await everythingIn(out.bytes) };
};
type Doc = PDFDocument;
type Entries = Record<string, unknown>;
const ref = (doc: Doc, entries: Entries) =>
  doc.context.register(doc.context.obj(entries as never));
const form = (doc: Doc, content: string, entries: Entries = {}) =>
  doc.context.register(
    doc.context.stream(content, {
      Type: "XObject",
      Subtype: "Form",
      BBox: [0, 0, 400, 100],
      ...entries,
    } as never),
  );
const F = {
  F: {
    Type: "Font",
    Subtype: "Type1",
    BaseFont: "Helvetica",
    Encoding: "WinAnsiEncoding",
  },
};

describe("what marked content says about removed letters", () => {
  it.each(KEYS)(
    "/%s beside the letters goes, and the rest stays",
    async (key) => {
      const bytes = await redactPage(
        `/P <</MCID 0 /Lang (en)>> BDC /Span <</${key} (Hi) /X#20Y /a#2Fb>> BDC ${at(30, "Hi")} EMC ` +
          `/Span <</${key} <${hex("ll")}>>> BDC ${at(41.4, "ll")} EMC EMC ` +
          `/Span <</${key} (kept)>> BDC ${at(90, "Bill")} EMC`,
      );
      const { all, bytes: out } = await remove(bytes);
      expect(says(all, "Hi")).toBe(false);
      expect(says(all, "ll")).toBe(false);
      expect(says(all, "kept")).toBe(true);
      expect(all).toContain("/MCID 0");
      expect(all).toContain("/X#20Y /a#2fb");
      expect(await lettersOf(out)).toBe("Bill");
    },
  );

  it("the whole word too, and the file is saved", async () => {
    const { all } = await remove(
      await redactPage(
        `/Span <</ActualText (Hill)>> BDC ${at(30, "Hill")} EMC ${at(90, "end")}`,
      ),
    );
    expect(says(all, "Hill")).toBe(false);
  });

  it.each([
    ["L", "L"],
    ["L#dd", "L#DD"],
    ["L#23dd", "L#23dd"],
  ])(
    "in a list the page names /%s, which other text may have as well",
    async (L, listed) => {
      const page = (tail: string) =>
        redactPage(`/Span /${L} BDC ${at(30, "Hill")} EMC ${tail}`, {
          resources: (doc) => ({
            Properties: {
              [listed]: ref(doc, {
                ActualText: PDFHexString.fromText("Hi-ll"),
                MCID: 3,
              }),
              M: ref(doc, { ActualText: PDFHexString.fromText("other") }),
            },
          }),
        });
      const alone = await remove(
        await page(`/Span /M BDC ${at(90, "end")} EMC`),
      );
      expect(says(alone.all, "Hi-ll")).toBe(false);
      expect(says(alone.all, "other")).toBe(true);
      expect(alone.all).toContain("/MCID 3");
      const shared = await remove(
        await page(`/Span /${L} BDC ${at(90, "end")} EMC`),
      );
      expect(says(shared.all, "Hi-ll")).toBe(true);
    },
  );

  it("in a form, and around a form", async () => {
    const bytes = await redactPage(
      `/Span <</Alt (around)>> BDC /X Do EMC /Span <</Alt (beside)>> BDC ${at(200, "end")} EMC`,
      {
        resources: (doc) => ({
          Font: F,
          XObject: {
            X: form(
              doc,
              `/Span <</ActualText (Hi)>> BDC ${at(30, "Hi")} EMC /Span /L BDC ${at(41.4, "ll")} EMC`,
              {
                Resources: {
                  Font: F,
                  Properties: {
                    L: ref(doc, { E: PDFHexString.fromText("l-l") }),
                  },
                },
              },
            ),
          },
        }),
      },
    );
    const { all, bytes: out } = await remove(bytes);
    for (const text of ["Hi", "l-l", "around"])
      expect(says(all, text)).toBe(false);
    expect(says(all, "beside")).toBe(true);
    expect(await lettersOf(out)).toBe("end");
  });
});

/** A tree of one section with two paragraphs, the first about MCID 0. */
const tagged = (kids: (doc: Doc, page: PDFRef) => Entries[]) => (doc: Doc) => {
  const page = doc.getPage(0).ref;
  const text = (t: string) => PDFHexString.fromText(t);
  const K = kids(doc, page).map((k, i) =>
    ref(doc, {
      Type: "StructElem",
      S: "Span",
      ActualText: text(i === 0 ? "H-ill" : "end-text"),
      Alt: text(i === 0 ? "H-alt" : "end-alt"),
      E: text(i === 0 ? "H-long" : "end-long"),
      ...k,
    }),
  );
  doc.catalog.set(
    PDFName.of("StructTreeRoot"),
    ref(doc, {
      Type: "StructTreeRoot",
      K: ref(doc, { Type: "StructElem", S: "Sect", Pg: page, K }),
    }),
  );
};
const GONE = ["H-ill", "H-alt", "H-long"];
const KEPT = ["end-text", "end-alt", "end-long"];

describe("what the structure tree says about removed letters", () => {
  const content = `/Span <</MCID 0>> BDC ${at(30, "Hill")} EMC /Span <</MCID 1>> BDC ${at(90, "end")} EMC`;
  it.each([
    ["a number", (n: number) => ({ K: n })],
    ["a list", (n: number) => ({ K: [n] })],
    ["a reference", (n: number) => ({ K: { Type: "MCR", MCID: n } })],
  ])("goes where the content is given as %s", async (_, kid) => {
    const { all } = await remove(
      await redactPage(content, { after: tagged(() => [kid(0), kid(1)]) }),
    );
    for (const text of GONE) expect(says(all, text)).toBe(false);
    for (const text of KEPT) expect(says(all, text)).toBe(true);
  });

  it("goes for content in a form, whose old copy is not kept", async () => {
    let old: PDFRef | undefined;
    const bytes = await redactPage(`/X Do ${at(200, "last")}`, {
      resources: (doc) => ({
        Font: F,
        XObject: { X: (old = form(doc, content, { Resources: { Font: F } })) },
      }),
      after: (doc) =>
        tagged((_, Pg) =>
          [0, 1].map((MCID) => ({ K: { Type: "MCR", Pg, Stm: old, MCID } })),
        )(doc),
    });
    const { all, bytes: out } = await remove(bytes);
    expect(all).not.toContain("(Hill)");
    for (const text of GONE) expect(says(all, text)).toBe(false);
    for (const text of KEPT) expect(says(all, text)).toBe(true);
    // The tree still leads to the content that is left.
    const doc = await PDFDocument.load(out);
    const stm = doc.context
      .enumerateIndirectObjects()
      .map(([, o]) => (o as PDFDict).get?.(PDFName.of("K")))
      .map((k) => (k as PDFDict | undefined)?.get?.(PDFName.of("Stm")))
      .find((s) => s instanceof PDFRef);
    expect(doc.context.lookup(stm)).toBeDefined();
  });
});

describe("the check after a removal", () => {
  it("reads what the content says about its text", async () => {
    // Nothing on the page is the word any more, but one list still says it.
    const bytes = await redactPage(
      `${at(30, "Hill")} /Span <</ActualText (Hill)>> BDC ${at(90, "***")} EMC`,
    );
    await expect(remove(bytes)).rejects.toThrow(
      /“Hill” is still in the file outside the page text/,
    );
  });

  it("lets a letter be that is a part of another one on the page", async () => {
    const bytes = await redactPage(
      `${at(30, "le")} /Span <</ActualText <${hex("e\u0301")}>>> BDC ${at(90, "\\351")} EMC`,
    );
    const { bytes: out } = await remove(bytes, "e");
    expect(await lettersOf(out)).toBe("l\u00e9");
  });

  it("lets it be where the word was left on the page", async () => {
    const bytes = await redactPage(
      `${at(30, "Hill")} /Span <</ActualText (Hill)>> BDC ${at(90, "Hill")} EMC`,
    );
    const [first] = await findOn(bytes, "Hill");
    const out = await removeFound(bytes, [first!]);
    expect(says(await everythingIn(out.bytes), "Hill")).toBe(true);
    expect(await lettersOf(out.bytes)).toBe("Hill");
  });
});
