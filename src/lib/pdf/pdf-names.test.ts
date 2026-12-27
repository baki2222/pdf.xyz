// @vitest-environment node
// @native-canvas
/**
 * A PDF name may hold any byte as `#xx`, the digits in either case. A page
 * finds its fonts and pictures by such names, so what is read must be the
 * same name however it is spelled, and saving must not make another of it.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import * as lib from "pdf-lib";
import { PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { hexNamedPdf, plainPdf, type HexNames } from "@/tests/hex-named-pdf";
import { renderPdfPages } from "@/tests/pdf-render";
import {
  everythingIn,
  findOn,
  redactPage,
  removeFound,
} from "@/tests/redact-page";
import { stripInvisibleText } from "../workers/strip-invisible-text";
import { type3Glyphs } from "../workers/translate/pdf-readers";
import {
  contentOperators,
  inventoryOf,
} from "../workers/pdf-office-export/page-inventory";
import { scanContentBalance } from "./content-isolation";
import { countDigitalSignatures } from "./digital-signatures";
import { parseContent } from "./editor/content-stream";
import { analyzePage } from "./editor/page-content";
import { mergePdfs } from "./engine";
import { extractPdfImages } from "./extract-images";
import { redactPdfByRemoval } from "./redact-remove";
import { nameOf, nameText } from "./pdf-names";

const load = (bytes: Uint8Array) =>
  PDFDocument.load(bytes, { updateMetadata: false });
const save = async (bytes: Uint8Array) =>
  (await load(bytes)).save({ useObjectStreams: false });
const pixels = async (pdf: Uint8Array) => {
  const [page] = await renderPdfPages(pdf, 200, { standardFonts: true });
  return page!;
};
/** Dark pixels between two columns of the page, 200 wide. */
const ink = (
  page: Awaited<ReturnType<typeof pixels>>,
  x0: number,
  x1: number,
) => {
  let dark = 0;
  for (let y = 0; y < page.height; y += 1)
    for (let x = x0; x < x1; x += 1)
      if (page.data[(y * page.width + x) * 4]! < 200) dark += 1;
  return dark;
};

describe("pdf-lib reads a name's bytes in either case", () => {
  it.each([
    ["one byte", "F#e4", "F#E4"],
    ["mixed digits", "F#eC#Ae", "F#EC#AE"],
    ["a letter written as its number", "#4aoin", "Join"],
    ["a line of them", "#cb#ce#cc#e5", "#CB#CE#CC#E5"],
  ])("%s", (_, lower, same) => {
    expect(PDFName.of(lower)).toBe(PDFName.of(same));
  });

  it("a # that starts no byte, and one that was written as a byte, stay", () => {
    expect(PDFName.of("F#g4").decodeText()).toBe("F#g4");
    expect(PDFName.of("F#4").decodeText()).toBe("F#4");
    // `#23` is the # itself, and what follows it is text.
    expect(PDFName.of("F#23e4").decodeText()).toBe("F#e4");
    expect(PDFName.of("F#23e4").toString()).toBe("/F#23e4");
    expect(PDFName.of("F#23e4")).not.toBe(PDFName.of("F#e4"));
  });

  it("the build for browsers reads as the one for Node does", () => {
    const root = path.dirname(
      createRequire(import.meta.url).resolve("pdf-lib/package.json"),
    );
    const decoder = (build: string) =>
      /var decodeName = [\s\S]*?\n};/
        .exec(
          readFileSync(
            path.join(root, build, "core/objects/PDFName.js"),
            "utf8",
          ),
        )![0]
        .replaceAll("utils_1.", "");
    expect(decoder("es")).toContain("charFromHexCode(hex)");
    expect(decoder("es")).toBe(decoder("cjs"));
  });
});

describe("a page still finds what it names, after a load and a save", () => {
  const spellings: [string, HexNames][] = [
    ["capital digits", { inDictionaries: "#E4" }],
    ["small digits", { inDictionaries: "#e4" }],
    ["small in the page only", { inDictionaries: "#E4", inContent: "#e4" }],
    ["small in the lists only", { inDictionaries: "#e4", inContent: "#E4" }],
    ["a # of its own", { inDictionaries: "#23e4" }],
  ];
  it.each(spellings)("%s: the same picture of the page", async (_, names) => {
    const pdf = hexNamedPdf(names);
    const before = await pixels(pdf);
    // Health: text, a picture and a form are there to be lost.
    expect(ink(before, 0, 95)).toBeGreaterThan(50);
    expect(ink(before, 100, 130)).toBeGreaterThan(500);
    expect(ink(before, 150, 190)).toBeGreaterThan(1000);
    const after = await pixels(await save(pdf));
    expect(Buffer.from(after.data).equals(Buffer.from(before.data))).toBe(true);
  });

  it.each(spellings)("%s: merged with another", async (_, names) => {
    const pdf = hexNamedPdf(names);
    const before = await pixels(pdf);
    const merged = await mergePdfs([pdf, hexNamedPdf({ inDictionaries: "" })]);
    const after = await pixels(merged);
    expect(Buffer.from(after.data).equals(Buffer.from(before.data))).toBe(true);
  });

  it.each(spellings)("%s: our own readers find them", async (_, names) => {
    const pdf = hexNamedPdf(names);
    const doc = await load(pdf);
    const page = analyzePage(lib, doc.getPage(0));
    expect(page.shows.map((s) => s.font?.baseFont ?? null)).not.toContain(null);
    expect(page.shows).toHaveLength(1);
    expect(page.images).toHaveLength(1);
    expect(page.forms).toHaveLength(1);
    expect(page.shows[0]!.alpha).toBe(0.5);
    // The colour of the letters is in a space the page names.
    expect(page.shows[0]!.fill.hex).toBe("#0000ff");
    const [inventory] = inventoryOf(await load(pdf));
    expect(inventory!.placements).toHaveLength(1);
  });
});

/** "#dd", three letters, as a name writes them. */
const NAMED = "#23dd";

describe("a # that belongs to the name stays in it", () => {
  it("a picture's memory is counted in the colours its page names", async () => {
    const pdf = (name: string, space: string) =>
      plainPdf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] /Contents 4 0 R /Resources << /ColorSpace << /C${name} /${space} >> /XObject << /I 5 0 R >> >> >>`,
        "<< /Length 5 >>stream\n/I Do\nendstream",
        `<< /Type /XObject /Subtype /Image /Width 500 /Height 500 /BitsPerComponent 8 /ColorSpace /C${name} /Length 1 >>stream\n0\nendstream`,
      ]);
    const images = async (name: string, space: string) =>
      inventoryOf(await load(pdf(name, space)))[0]!.images;
    const grey = await images("", "DeviceGray");
    expect(grey).toHaveLength(1);
    // Health: four colours are more memory than one.
    expect(await images("", "DeviceCMYK")).not.toEqual(grey);
    for (const name of [NAMED, "#dd"])
      expect(await images(name, "DeviceGray")).toEqual(grey);
  });

  it("nameOf says exactly the text, and nameText reads it back", () => {
    for (const text of ["C#dd", "C#DD", "#23", "plain", "\xcb\xce", "a b/c"]) {
      const name = nameOf(lib, text);
      expect(name.decodeText()).toBe(text);
      expect(nameText(name.toString().slice(1))).toBe(text);
    }
    // Control: PDFName.of reads the same text as two bytes.
    expect(PDFName.of("C#dd").decodeText()).toBe("C\xdd");
  });

  it("our content reader takes # and two digits, nothing less", () => {
    const names = (text: string) =>
      parseContent(new Uint8Array(Buffer.from(text, "latin1"))).map(
        ({ args }) => (args[0] as { v: string }).v,
      );
    expect(names("/A#4aB x /A#4AB x /A#4g x /A#g4 x /A#4 x /A#23dd x")).toEqual(
      ["AJB", "AJB", "A#4g", "A#g4", "A#4", "A#dd"],
    );
  });

  it("text that is not seen is taken out of a form of that name", async () => {
    const hidden = "BT 3 Tr /F 9 Tf (secret) Tj ET 0 0 9 9 re f";
    const pdf = (name: string) =>
      plainPdf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] /Contents 4 0 R /Resources << /XObject << /X${name} 5 0 R >> >> >>`,
        `<< /Length ${name.length + 5} >>stream\n/X${name} Do\nendstream`,
        `<< /Type /XObject /Subtype /Form /BBox [0 0 9 9] /Length ${hidden.length} >>stream\n${hidden}\nendstream`,
      ]);
    expect((await stripInvisibleText(pdf(""))).removed).toBe(1);
    expect((await stripInvisibleText(pdf(NAMED))).removed).toBe(1);
    expect((await stripInvisibleText(pdf("#dd"))).removed).toBe(1);
  });

  it("a drawn font of that name, and its drawn letter, are found", async () => {
    const proc = "500 0 d0 0 0 9 9 re f";
    const pdf = (name: string) =>
      plainPdf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] /Contents 4 0 R /Resources << /Font << /F${name} 5 0 R >> >> >>`,
        `<< /Length ${name.length + 24} >>stream\nBT /F${name} 9 Tf (A) Tj ET \nendstream`,
        `<< /Type /Font /Subtype /Type3 /FontBBox [0 0 9 9] /FontMatrix [1 0 0 1 0 0] /FirstChar 65 /LastChar 65 /Widths [500] /Encoding << /Differences [65 /g${name}] >> /CharProcs << /g${name} 6 0 R >> >>`,
        `<< /Length ${proc.length} >>stream\n${proc}\nendstream`,
      ]);
    for (const name of ["", NAMED, "#dd"]) {
      const fonts = await type3Glyphs(pdf(name));
      expect(fonts.map((f) => f.used.map((g) => g.content.trim()))).toEqual([
        [proc],
      ]);
    }
  });
});

describe("what is taken off a page leaves the file, whatever its name", () => {
  const pictures = async (bytes: Uint8Array) =>
    (await load(bytes)).context
      .enumerateIndirectObjects()
      .filter(
        ([, object]) =>
          object instanceof lib.PDFRawStream &&
          object.dict.get(PDFName.of("Subtype")) === PDFName.of("Image"),
      ).length;
  it.each(["", "#dd", "#DD", NAMED])("a picture /I%s", async (name) => {
    const out = await redactPdfByRemoval(
      hexNamedPdf({ inDictionaries: name }),
      { rects: [{ page: 1, x: 150, y: 10, width: 40, height: 40 }] },
      { decodeJpeg: null },
    );
    // The covered copy is there, the old picture is not.
    expect(await pictures(out.bytes)).toBe(1);
    expect(await everythingIn(out.bytes)).toContain("/Redacted1");
  });

  it.each(["Client", "Client#dd", NAMED])(
    "a word in /Info /%s",
    async (key) => {
      const page = await redactPage("BT /F 12 Tf 30 50 Td (Hill) Tj ET", {
        after: (doc) => {
          const info = doc.context.obj({});
          info.set(PDFName.of(key), lib.PDFHexString.fromText("Hill & Sons"));
          doc.context.trailerInfo.Info = doc.context.register(info);
        },
      });
      const { bytes } = await removeFound(page, await findOn(page, "Hill"));
      const info = (await load(bytes)).context.lookup(
        (await load(bytes)).context.trailerInfo.Info,
      ) as lib.PDFDict;
      const left = info.lookup(PDFName.of(key), lib.PDFHexString).decodeText();
      expect(left).toContain("Sons");
      expect(left).not.toContain("Hill");
    },
  );
});

describe("a form's own font names", () => {
  const form = (name: string, BaseFont: string, field: string) =>
    plainPdf([
      `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [4 0 R] /DR << /Font << /${name} << /Type /Font /Subtype /Type1 /BaseFont /${BaseFont} >> >> >> >> >>`,
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 99 99] /Annots [4 0 R] >>",
      `<< /Type /Annot /Subtype /Widget /FT /Tx /T (${field}) /P 3 0 R /Rect [0 0 50 20] /DA (/${name} 9 Tf 0 g) >>`,
    ]);
  it.each(["H", "H#dd", "H#23dd"])(
    "/%s of three files stay three fonts",
    async (name) => {
      const doc = await load(
        await mergePdfs([
          form(name, "Helvetica", "a"),
          form(name, "Courier", "b"),
          form(name, "Times-Roman", "c"),
        ]),
      );
      const fonts = doc.catalog
        .lookup(PDFName.of("AcroForm"), lib.PDFDict)
        .lookup(PDFName.of("DR"), lib.PDFDict)
        .lookup(PDFName.of("Font"), lib.PDFDict);
      const used = doc
        .getForm()
        .getFields()
        .map((field) => {
          const da = field.acroField.getDefaultAppearance()!;
          const font = /\/(\S+)/.exec(da)![1]!;
          return String(
            fonts
              .lookup(PDFName.of(font), lib.PDFDict)
              .get(PDFName.of("BaseFont")),
          );
        });
      expect(used).toEqual(["/Helvetica", "/Courier", "/Times-Roman"]);
      // The new name is the old one and a number.
      expect(fonts.keys().map((k) => k.decodeText())).toEqual([
        PDFName.of(name).decodeText(),
        `${PDFName.of(name).decodeText()}_2`,
        `${PDFName.of(name).decodeText()}_3`,
      ]);
    },
  );
});

describe("a picture written in the page itself", () => {
  // Four bytes of data, the second and third spelling the end of it.
  const plain = "/W 4 /H 1 /BPC 8 /CS /G ID a EI q\nEI Q";
  const spelled = "/#57 4 /H 1 /B#50#43 8 /CS /#47 ID a EI q\nEI Q";
  const bytes = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));

  it("is measured by its sides, however their names are spelled", () => {
    const of = (entries: string) =>
      scanContentBalance(bytes(`q BI ${entries} ID \x01\x02\x03\x04 EI Q`));
    const known = of("/W 4 /H 1 /BPC 8 /CS /G");
    expect(known).toEqual({ surplus: [], open: 0, uncertain: false });
    expect(of("/#57 4 /#48 1 /B#50#43 8 /C#53 /#47")).toEqual(known);
    // Every letter as its number: the longest key is 48 characters so.
    const numbered = (key: string) =>
      `/${[...key].map((c) => `#${c.charCodeAt(0).toString(16)}`).join("")}`;
    expect(numbered("BitsPerComponent")).toHaveLength(49);
    expect(
      of(
        `${numbered("Width")} 4 ${numbered("Height")} 1 ${numbered("BitsPerComponent")} 8 ${numbered("ColorSpace")} /G`,
      ),
    ).toEqual(known);
    // Control: another key says nothing about its size.
    expect(of("/#58 4 /#48 1 /B#50#43 8 /C#53 /#47").uncertain).toBe(true);
  });

  it("has one dictionary for our readers", () => {
    const [a, b] = [plain, spelled].map((text) => {
      const [op] = [...contentOperators(bytes(`BI ${text}`))];
      return [...op!.inline!.keys()];
    });
    expect(a).toEqual(["W", "H", "BPC", "CS"]);
    expect(b).toEqual(a);
  });

  it("is reported with its filter", async () => {
    const skipped = async (filter: string) => {
      const content = `q BI /W 1 /H 1 /BPC 8 /CS /G ${filter} ID 00> EI Q`;
      const pdf = plainPdf([
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 9 9] /Contents 4 0 R >>",
        `<< /Length ${content.length} >>stream\n${content}\nendstream`,
      ]);
      return (await extractPdfImages(pdf)).skipped;
    };
    const known = await skipped("/F /AHx");
    expect(JSON.stringify(known)).toContain("AHx");
    expect(await skipped("/#46 /A#48x")).toEqual(known);
  });
});

describe("how many signatures a file has", () => {
  const signed = (key: string) =>
    plainPdf([
      "<< /Type /Catalog >>",
      `<< /Type /Sig /${key} [0 10 20 30] /Contents <00> >>`,
    ]);
  it("counts one however its keys are spelled", () => {
    expect(countDigitalSignatures(signed("Range"))).toBe(0);
    expect(countDigitalSignatures(signed("ByteRange"))).toBe(1);
    expect(countDigitalSignatures(signed("Byte#52ange"))).toBe(1);
    expect(countDigitalSignatures(signed("B#79teRang#65"))).toBe(1);
    expect(countDigitalSignatures(signed("#4#42yteRange"))).toBe(0);
  });
});
