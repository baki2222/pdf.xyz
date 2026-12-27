// @vitest-environment node
/**
 * Which PDFs are taken through Ghostscript for their colours, and what comes of
 * it. What Ghostscript itself makes of them is read in the image
 * (`./image-proof`, "colours made for print").
 */
import {
  PDFDocument,
  PDFName,
  PDFString,
  degrees,
  type PDFContext,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import { AttemptAbortedError } from "../attempt-abort";
import {
  inScreenColours,
  outlinesLetters,
  printColoursIn,
  type ToScreenColours,
} from "./print-colours";
import { FOUR_INKS_JPEG } from "./proof-pictures";

type Obj = Parameters<PDFContext["obj"]>[0];
interface Made {
  content?: string | string[];
  resources?: (context: PDFContext) => Record<string, unknown>;
  page?: (context: PDFContext) => Record<string, unknown>;
}

/** One page of this, after `before` pages of nothing. */
async function pdf({ content = "", resources, page }: Made, before = 0) {
  const doc = await PDFDocument.create();
  for (let n = 0; n < before; n++) doc.addPage([100, 100]);
  const { node } = doc.addPage([100, 100]);
  const { context } = doc;
  const streams = [content]
    .flat()
    .map((text) => context.register(context.flateStream(text)));
  node.set(PDFName.of("Contents"), context.obj(streams));
  if (resources)
    node.set(PDFName.of("Resources"), context.obj(resources(context) as Obj));
  for (const [key, value] of Object.entries(page?.(context) ?? {}))
    node.set(PDFName.of(key), context.obj(value as Obj));
  return doc.save();
}
const seen = async (made: Made, bounds = {}) =>
  printColoursIn(await pdf(made), [1], bounds);

const icc = (context: PDFContext, n: number) => [
  "ICCBased",
  context.register(context.stream("profile", { N: n })),
];
const TINT = { FunctionType: 2, Domain: [0, 1], N: 1, C0: [0], C1: [1] };
const spot = (alternate: unknown) => ["Separation", "Gold", alternate, TINT];
const image = (context: PDFContext, dict: Record<string, unknown>) =>
  context.register(
    context.stream(FOUR_INKS_JPEG, {
      Type: "XObject",
      Subtype: "Image",
      Width: 16,
      Height: 16,
      BitsPerComponent: 8,
      ...dict,
    } as never),
  );
const form = (
  context: PDFContext,
  content: string,
  dict: Record<string, unknown> = {},
) =>
  context.register(
    context.flateStream(content, {
      Subtype: "Form",
      BBox: [0, 0, 9, 9],
      ...dict,
    } as never),
  );

describe("colours made for print are found", () => {
  it.each<[string, Made]>([
    ["k", { content: "0 0 0 1 k 0 0 9 9 re f" }],
    ["K", { content: "q\n.1 1 0 0 K\n0 0 9 9 re S Q" }],
    ["k, parted from its numbers", { content: ["0 1 1 0", "k 0 0 9 9 re f"] }],
    ["k after a comment", { content: "1 0 0 0 % cyan\nk 0 0 9 9 re f" }],
    [
      "k, its numbers parted by a comment",
      { content: "1 0 % cyan\n0 0 k 0 0 9 9 re f" },
    ],
    ["k, far from its numbers", { content: `1 0 0 0${" ".repeat(300)}k` }],
    [
      "k after an inline picture whose end touches its bytes",
      {
        content:
          "BI /W 4 /H 1 /BPC 8 /CS /G ID abcdEI Q\n1 0 0 0 k 0 0 9 9 re f",
      },
    ],
    ["cs", { content: "/DeviceCMYK cs 0 1 1 0 sc 0 0 9 9 re f" }],
    [
      "an inline picture",
      {
        content: "BI /W 1 /H 1 /BPC 8 /CS /CMYK ID \u0001\u0002\u0003\u0004 EI",
      },
    ],
    [
      "an inline picture with a palette",
      {
        content: "BI /W 1 /H 1 /BPC 8 /CS [/I /CMYK 0 <00ff0000>] ID \u0000 EI",
      },
    ],
  ])("in a page's content: %s", async (_, made) => {
    expect(await seen(made)).toBe("yes");
  });

  it.each<[string, (context: PDFContext) => unknown]>([
    ["a profile with four parts", (c) => icc(c, 4)],
    ["a spot colour", () => spot("DeviceCMYK")],
    ["a spot colour over a profile", (c) => spot(icc(c, 4))],
    ["several inks", () => ["DeviceN", ["Gold", "Cyan"], "DeviceCMYK", TINT]],
    ["a palette", () => ["Indexed", "DeviceCMYK", 0, PDFString.of("abcd")]],
    ["a pattern's own colour", () => ["Pattern", "DeviceCMYK"]],
  ])("in a named colour space: %s", async (_, space) => {
    expect(
      await seen({
        content: "/C cs 1 scn",
        resources: (c) => ({ ColorSpace: { C: space(c) } }),
      }),
    ).toBe("yes");
  });

  it.each<[string, (context: PDFContext) => Record<string, unknown>]>([
    [
      "a picture",
      (c) => ({
        XObject: {
          X: image(c, { ColorSpace: "DeviceCMYK", Filter: "DCTDecode" }),
        },
      }),
    ],
    ["a form", (c) => ({ XObject: { X: form(c, "1 0 0 0 k") } })],
    [
      "a form in a form",
      (c) => ({
        XObject: {
          X: form(c, "/Y Do", {
            Resources: { XObject: { Y: form(c, "1 0 0 0 K") } },
          }),
        },
      }),
    ],
    [
      "a pattern",
      (c) => ({ Pattern: { P: form(c, "1 0 0 0 k", { PatternType: 1 }) } }),
    ],
    [
      "a pattern that is a fade",
      () => ({
        Pattern: {
          P: {
            PatternType: 2,
            Shading: { ShadingType: 2, ColorSpace: "DeviceCMYK" },
          },
        },
      }),
    ],
    [
      "a fade",
      () => ({
        Shading: { S: { ShadingType: 2, ColorSpace: spot("DeviceCMYK") } },
      }),
    ],
    [
      "a drawn letter",
      (c) => ({
        Font: {
          F: {
            Type: "Font",
            Subtype: "Type3",
            CharProcs: { a: form(c, "9 0 d0 1 0 0 0 k") },
          },
        },
      }),
    ],
    [
      "a soft mask",
      (c) => ({
        ExtGState: {
          G: { SMask: { S: "Luminosity", G: form(c, "0 0 0 1 k") } },
        },
      }),
    ],
  ])("in %s", async (_, resources) => {
    expect(await seen({ resources })).toBe("yes");
  });

  it("in a note's look, and in one that is yet to be drawn", async () => {
    const note = (dict: (c: PDFContext) => Record<string, unknown>) =>
      seen({
        page: (c) => ({
          Annots: [{ Subtype: "Widget", Rect: [0, 0, 9, 9], ...dict(c) }],
        }),
      });
    expect(await note((c) => ({ AP: { N: form(c, "0 0 0 1 k") } }))).toBe(
      "yes",
    );
    expect(
      await note((c) => ({ AP: { N: { On: form(c, "0 0 0 1 k") } } })),
    ).toBe("yes");
    expect(await note(() => ({ MK: { BG: [0, 1, 0, 0] } }))).toBe("yes");
    expect(
      await note(() => ({ DA: PDFString.of("/Helv 9 Tf 0 0 0 1 k") })),
    ).toBe("yes");
    expect(await note(() => ({ MK: { BG: [0, 1, 0] } }))).toBe("no");
  });

  it("in resources the page has from its parent", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([9, 9]);
    page.node.delete(PDFName.of("Resources"));
    page.node
      .Parent()!
      .set(
        PDFName.of("Resources"),
        doc.context.obj({ ColorSpace: { C: icc(doc.context, 4) } } as Obj),
      );
    expect(await printColoursIn(await doc.save(), [1])).toBe("yes");
  });

  it("in a JPEG 2000 that names its own colours", async () => {
    const box = (kind: string, bytes: number[]) =>
      Uint8Array.from([
        ...[0, 0, 0, bytes.length + 8],
        ...Buffer.from(kind),
        ...bytes,
      ]);
    const jp2 = (colours: number[]) =>
      seen({
        resources: (c) => ({
          XObject: {
            X: c.register(
              c.stream(box("colr", colours), {
                Subtype: "Image",
                Filter: "JPXDecode",
              }),
            ),
          },
        }),
      });
    expect(await jp2([1, 0, 0, 0, 0, 0, 12])).toBe("yes");
    expect(await jp2([1, 0, 0, 0, 0, 0, 16])).toBe("no");
  });
});

describe("a PDF without them is left alone", () => {
  it.each<[string, Made]>([
    ["screen colours", { content: "1 0 0 rg 0 0 1 RG 0.5 g 0 0 9 9 re f" }],
    [
      "a k in its words, its numbers and its names",
      {
        content:
          "BT (1 0 0 0 k ) Tj <316b> Tj /k gs ET\n% 1 0 0 0 k\n/CMYK gs (DeviceCMYK) Tj",
      },
    ],
    [
      "a k in an inline picture's bytes",
      { content: "BI /W 9 /H 1 /BPC 8 /CS /G ID abc 1 0 0 0 k EI" },
    ],
    [
      "profiles, spots and palettes for screens",
      {
        resources: (c) => ({
          ColorSpace: {
            A: icc(c, 3),
            B: spot("DeviceRGB"),
            C: ["Indexed", "DeviceRGB", 0, PDFString.of("abc")],
            D: "Pattern",
          },
        }),
      },
    ],
    [
      "a see-through group that only names them",
      { page: () => ({ Group: { S: "Transparency", CS: "DeviceCMYK" } }) },
    ],
  ])("%s", async (_, made) => {
    expect(await seen(made)).toBe("no");
  });

  it("reads content that many pages share once", async () => {
    const doc = await PDFDocument.create();
    const shared = doc.context.register(
      doc.context.flateStream("0 0 9 9 re f\n".repeat(100)),
    );
    for (let n = 0; n < 5; n++)
      doc.addPage([9, 9]).node.set(PDFName.of("Contents"), shared);
    const bytes = await doc.save();
    const room = { bytes: 2000 };
    expect(await printColoursIn(bytes, [1, 2, 3, 4, 5], room)).toBe("no");
    expect(await printColoursIn(bytes, [1], { bytes: 1000 })).toBe("unknown");
  });

  it("asks only the pages that will be drawn", async () => {
    const bytes = await pdf({ content: "0 0 0 1 k" }, 2);
    expect(await printColoursIn(bytes, [1, 2])).toBe("no");
    expect(await printColoursIn(bytes, [2, 3])).toBe("yes");
  });

  it("comes back from forms that hold each other", async () => {
    expect(
      await seen({
        resources: (c) => {
          const own = c.nextRef();
          c.assign(
            own,
            c.flateStream("/X Do", {
              Subtype: "Form",
              Resources: { XObject: { X: own } },
            } as never),
          );
          return { XObject: { X: own } };
        },
      }),
    ).toBe("no");
  });
});

describe("letters drawn as a line", () => {
  const says = (content: string) => outlinesLetters(Buffer.from(content));

  it("are found in the content, and no other letters are", () => {
    for (const yes of ["2 Tr", "BT 1\nTr(a)Tj", "0 Tr 3 Tr 5 Tr", "6.0  Tr ET"])
      expect(says(yes), yes).toBe(true);
    for (const no of ["0 Tr", "3 Tr", "7 Tr", "4 Tr", "/Tr 2 Tf", "2 Tz", "Tr"])
      expect(says(no), no).toBe(false);
  });

  it("are looked for no longer than the reading may take", async () => {
    const looks = async (content: string) => {
      let n = 0;
      await printColoursIn(await pdf({ content }), [1], { now: () => n++ });
      return n;
    };
    const more = (await looks("0 Tr ".repeat(41_000))) - (await looks("0 Tr "));
    expect(more).toBe(10);
  });

  it("are looked for in forms, and taken as there when not all was read", async () => {
    const of = async (made: Made) =>
      (await inScreenColours(await pdf(made), [1], 1, undefined)).outlines;
    const inForm = (content: string) => ({
      resources: (context: PDFContext) => ({
        XObject: { F: form(context, content) },
      }),
    });
    expect(await of(inForm("BT 2 Tr (a) Tj ET"))).toBe(true);
    expect(await of(inForm("BT 0 Tr (a) Tj ET"))).toBe(false);
    expect(await of({ content: "0 0 0 1 k" })).toBe(true);
    expect(
      (await inScreenColours(new Uint8Array([1]), [1], 1, undefined)).outlines,
    ).toBe(true);
  });
});

describe("the bounds", () => {
  const long = `${"0 0 9 9 re f\n".repeat(400)}0 0 0 1 k`;

  it("end the reading, and say so", async () => {
    expect(await seen({ content: long })).toBe("yes");
    expect(await seen({ content: long }, { bytes: 1000 })).toBe("unknown");
    expect(await seen({ content: long }, { objects: 0 })).toBe("unknown");
    let clock = 0;
    expect(
      await seen({ content: long }, { ms: 5, now: () => (clock += 10) }),
    ).toBe("unknown");
    // Declared colours are read before any content is.
    expect(
      await seen(
        {
          content: long,
          resources: (c) => ({ ColorSpace: { C: icc(c, 4) } }),
        },
        { bytes: 10 },
      ),
    ).toBe("yes");
  });

  it("a file or a stream that cannot be read is unknown, not a no", async () => {
    expect(await printColoursIn(new Uint8Array([1, 2, 3]), [1])).toBe(
      "unknown",
    );
    expect(
      await seen({
        page: (c) => ({
          Contents: c.register(c.stream("zzz", { Filter: "NoSuchDecode" })),
        }),
      }),
    ).toBe("unknown");
  });
});

describe("inScreenColours", () => {
  const print = () => pdf({ content: "0 0 0 1 k 0 0 9 9 re f" });
  const to =
    (bytes: () => Promise<Uint8Array>): ToScreenColours =>
    async () => ({ pdf: await bytes(), lost: [], unsure: [] });
  const sized = async (
    pages: [number, number][],
    turn = 0,
    crop?: [number, number, number, number],
  ) => {
    const doc = await PDFDocument.create();
    for (const size of pages) {
      const page = doc.addPage(size);
      page.setRotation(degrees(turn));
      if (crop) page.setCropBox(...crop);
    }
    return doc.save();
  };

  it("hands on what Ghostscript made, and says nothing", async () => {
    const changed = await sized([[100, 100]]);
    const asked: unknown[] = [];
    const given = await print();
    expect(
      await inScreenColours(given, [1], 777, async (bytes, pages, ms) => {
        asked.push([bytes, pages, ms]);
        return { pdf: changed, lost: [], unsure: [] };
      }),
    ).toEqual({ pdf: changed, outlines: false });
    expect(asked).toEqual([[given, [1], 777]]);
  });

  it("does not ask it for a PDF without them", async () => {
    const plain = await pdf({ content: "1 0 0 rg" });
    const never: ToScreenColours = () => {
      throw new Error("asked");
    };
    const out = await inScreenColours(plain, [1], 777, never);
    expect(out).toEqual({ pdf: plain, outlines: false });
    expect(out.pdf).toBe(plain);
  });

  it("goes on with the PDF as it came, and says so, when there is no good answer", async () => {
    const given = await print();
    const kept = { pdf: given, printColours: "kept", outlines: true };
    const answer = (how: ToScreenColours | undefined, ms = 777) =>
      inScreenColours(given, [1], ms, how);
    expect(await answer(undefined)).toEqual(kept);
    expect(
      await answer(to(() => Promise.reject(new Error("gs failed")))),
    ).toEqual(kept);
    expect(await answer(to(async () => new Uint8Array([1])))).toEqual(kept);
    expect(
      await answer(
        to(() =>
          sized([
            [100, 100],
            [100, 100],
          ]),
        ),
      ),
    ).toEqual(kept);
    expect(await answer(to(() => sized([[100, 102]])))).toEqual(kept);
    // No time is left for it.
    expect(
      await answer(
        to(() => sized([[100, 100]])),
        0,
      ),
    ).toEqual(kept);
  });

  it("compares pages as they are shown", async () => {
    const turned = await PDFDocument.load(
      await sized([[200, 300]], 90, [10, 20, 100, 50]),
    );
    turned
      .getPage(0)
      .node.set(
        PDFName.of("Contents"),
        turned.context.register(turned.context.stream("0 0 0 1 k")),
      );
    const given = await turned.save();
    const good = await sized([[50, 100]]);
    expect(
      await inScreenColours(
        given,
        [1],
        1,
        to(async () => good),
      ),
    ).toEqual({ pdf: good, outlines: false });
    const flat = await sized([[100, 50]]);
    expect(
      (
        await inScreenColours(
          given,
          [1],
          1,
          to(async () => flat),
        )
      ).printColours,
    ).toBe("kept");
  });

  it("knows a page whose box is written from another corner", async () => {
    const good = await sized([[100, 200]]);
    for (const box of [
      [100, 200, 0, 0],
      [0, 200, 100, 0],
    ]) {
      const given = await pdf({
        content: "0 0 0 1 k",
        page: () => ({ MediaBox: box }),
      });
      const out = await inScreenColours(
        given,
        [1],
        1,
        to(async () => good),
      );
      expect(out).toEqual({ pdf: good, outlines: false });
    }
  });

  it("names print colours that are still there afterwards", async () => {
    const still = await pdf({ content: "1 0 0 0 k 0 0 9 9 re f" });
    expect(
      await inScreenColours(
        await print(),
        [1],
        1,
        to(async () => still),
      ),
    ).toEqual({ pdf: still, printColours: "kept", outlines: true });
  });

  it("does not run it blind, and passes a lost attempt on", async () => {
    const broken = new Uint8Array([1, 2, 3]);
    expect(
      await inScreenColours(
        broken,
        [1],
        777,
        to(() => sized([[9, 9]])),
      ),
    ).toEqual({ pdf: broken, printColours: "unchecked", outlines: true });
    await expect(
      inScreenColours(await print(), [1], 777, () =>
        Promise.reject(new AttemptAbortedError()),
      ),
    ).rejects.toBeInstanceOf(AttemptAbortedError);
  });
});
