// @vitest-environment jsdom
// @native-canvas
/**
 * Audit redact-pdf#3 (2026-11-06, re-measured 2026-11-29): Find and Detect
 * read only pdf.js's page text, so an ID number typed into a form field or
 * written in a comment got "No matches", and the panel told the user to
 * cover those by hand. Now both are searched too, each match boxed at its
 * field or comment, so it is removed with everything else.
 *
 * The proof reads the DOWNLOADED bytes of both methods: every string in every
 * object, and every decoded stream, is scanned for the number — zero hits —
 * and the same scan finds it in the input (the positive control). The
 * flatten run uses the real rasterizer (pdf.js onto `@napi-rs/canvas`, as
 * `co02-redact-chain.test.ts` sets it up).
 */
import { createRequire } from "node:module";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
  StandardFonts,
  decodePDFRawStream,
  type PDFObject,
} from "pdf-lib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redactPdf } from "./redact";
import {
  DETECT_MATCH,
  detectPersonalData,
  findTextMatches,
  readRedactText,
} from "./redact-find";
import { redactPdfByRemoval } from "./redact-remove";
import type { PdfTextReader } from "./text";

const requireHere = createRequire(import.meta.url);
const napi = createRequire(requireHere.resolve("pdfjs-dist/package.json"))(
  "@napi-rs/canvas",
) as { createCanvas(width: number, height: number): HTMLCanvasElement };

beforeEach(async () => {
  await import("pdfjs-dist/legacy/build/pdf.mjs");
  const worker: unknown = await import(
    // @ts-expect-error -- pdfjs-dist ships no type declarations for its worker.
    "pdfjs-dist/legacy/build/pdf.worker.mjs"
  );
  vi.stubGlobal("pdfjsWorker", worker);
  const createElement = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((
    tag: string,
    options?: ElementCreationOptions,
  ) => {
    if (tag.toLowerCase() !== "canvas") return createElement(tag, options);
    return napi.createCanvas(1, 1);
  }) as typeof document.createElement);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const legacy: PdfTextReader = async () =>
  (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as Awaited<
    ReturnType<PdfTextReader>
  >;

const ID = "4729-1138";
const EMAIL = "rahim.uddin@mail.test";
const FIELD_RECT = { x: 150, y: 600, width: 220, height: 22 };
const NOTE_RECT = [400, 500, 420, 520] as const;

/** Page 1: page text, a filled ID field, an e-mail field. Page 2: a comment. */
async function filledPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const one = doc.addPage([595, 842]);
  one.drawText("Applicant details", { x: 56, y: 760, size: 14, font });
  const form = doc.getForm();
  const id = form.createTextField("applicant.id");
  id.setText(`ID ${ID}`);
  id.addToPage(one, FIELD_RECT);
  const mail = form.createTextField("applicant.email");
  mail.setText(EMAIL);
  mail.addToPage(one, { x: 150, y: 560, width: 220, height: 22 });
  const two = doc.addPage([595, 842]);
  two.drawText("Notes", { x: 56, y: 760, size: 14, font });
  two.node.set(
    PDFName.of("Annots"),
    doc.context.obj([
      doc.context.register(
        doc.context.obj({
          Type: "Annot",
          Subtype: "Text",
          Rect: [...NOTE_RECT],
          Contents: PDFString.of(`Call about ${ID} on Monday`),
        }),
      ),
    ]),
  );
  return doc.save();
}

/** Every place `needle` appears in a saved file: strings, and decoded streams. */
async function occurrences(bytes: Uint8Array, needle: string): Promise<number> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  let hits = 0;
  const seen = new Set<PDFObject>();
  const walk = (o: PDFObject | undefined): void => {
    if (!o || seen.has(o)) return;
    seen.add(o);
    if (o instanceof PDFString || o instanceof PDFHexString) {
      if (o.decodeText().includes(needle)) hits++;
    } else if (o instanceof PDFDict) {
      for (const [, v] of o.entries()) walk(v);
    } else if (o instanceof PDFArray) {
      for (const v of o.asArray()) walk(v);
    } else if (o instanceof PDFRawStream) {
      walk(o.dict);
      let data: Uint8Array;
      try {
        data = decodePDFRawStream(o).decode();
      } catch {
        data = o.contents;
      }
      if (Buffer.from(data).toString("latin1").includes(needle)) hits++;
    }
  };
  for (const [, obj] of doc.context.enumerateIndirectObjects()) walk(obj);
  walk(doc.context.trailerInfo.Info);
  return hits;
}

describe("Find and Detect search form fields and comments (audit redact-pdf#3)", () => {
  it("positive control: the number is in the input, and not in pdf.js's page text", async () => {
    const bytes = await filledPdf();
    expect(await occurrences(bytes, ID)).toBeGreaterThanOrEqual(2);
    const { extractPdfText } = await import("./text");
    const text = await extractPdfText(bytes, legacy);
    expect(text.pages.join(" ")).not.toContain(ID);
  });

  it("Find lists the number in the field and in the comment, boxed where each sits", async () => {
    const index = await readRedactText(await filledPdf(), legacy);
    const { matches } = findTextMatches(index, ID, {
      matchCase: false,
      wholeWord: false,
    });
    expect(matches.map((m) => [m.page, m.text, m.source])).toEqual([
      [1, ID, { kind: "field", name: "applicant.id" }],
      [2, ID, { kind: "comment", subtype: "Text" }],
    ]);
    // Within 1 pt: pdf-lib grows a widget by half its 1 pt border on each side.
    const near = (a: number, b: number) => Math.abs(a - b) <= 1;
    const [field, note] = matches;
    expect(field!.rects).toHaveLength(1);
    const r = field!.rects[0]!;
    expect(
      near(r.x, FIELD_RECT.x) &&
        near(r.y, FIELD_RECT.y) &&
        near(r.width, FIELD_RECT.width) &&
        near(r.height, FIELD_RECT.height),
    ).toBe(true);
    const n = note!.rects[0]!;
    expect([n.x, n.y, n.width, n.height]).toEqual([400, 500, 20, 20]);
    // The context shown is the field's own text, not the page's.
    expect(field!.before).toBe("ID ");
    // Nothing on the page is reported as unsearched any more.
    expect(index.notSearched).toEqual({ formFields: [], comments: [] });
  });

  // Review finding 10 (2026-11-29): a comment whose words are only in /RC
  // (rich text, no /Contents) is indexed, and the copy says so, but no test
  // held one, so dropping the /RC read left everything green.
  it("Find lists a number written only in a comment's rich text, without the markup", async () => {
    const doc = await PDFDocument.load(await filledPdf());
    const note = doc
      .getPage(1)
      .node.lookup(PDFName.of("Annots"), PDFArray)
      .lookup(0, PDFDict);
    note.delete(PDFName.of("Contents"));
    note.set(
      PDFName.of("RC"),
      PDFString.of(
        `<?xml version="1.0"?><body xmlns="http://www.w3.org/1999/xhtml"><p>Call about <b>${ID}</b> on Monday</p></body>`,
      ),
    );
    const bytes = await doc.save();
    // Positive control: the number is in the file only inside the markup.
    const saved = await PDFDocument.load(bytes);
    const kept = saved
      .getPage(1)
      .node.lookup(PDFName.of("Annots"), PDFArray)
      .lookup(0, PDFDict);
    expect(kept.get(PDFName.of("Contents"))).toBeUndefined();
    expect((kept.lookup(PDFName.of("RC")) as PDFString).decodeText()).toContain(
      ID,
    );
    const index = await readRedactText(bytes, legacy);
    const { matches } = findTextMatches(index, ID, {
      matchCase: false,
      wholeWord: false,
    });
    expect(matches.map((m) => [m.page, m.text, m.source])).toEqual([
      [1, ID, { kind: "field", name: "applicant.id" }],
      [2, ID, { kind: "comment", subtype: "Text" }],
    ]);
    expect(matches[1]!.before).not.toMatch(/[<>]/);
    expect(matches[1]!.rects[0]).toMatchObject({ x: 400, y: 500 });
  });

  it("Detect finds an e-mail address typed into a field", async () => {
    const index = await readRedactText(await filledPdf(), legacy);
    const { matches } = detectPersonalData(index, ["email"]);
    expect(matches.map((m) => [m.page, m.text, m.source?.kind])).toEqual([
      [1, EMAIL, "field"],
    ]);
    expect(matches[0]!.match).toEqual(DETECT_MATCH);
  });

  it("Flatten: after redaction the number is in no string or stream of the download", async () => {
    const bytes = await filledPdf();
    const index = await readRedactText(bytes, legacy);
    const { matches } = findTextMatches(index, ID, {
      matchCase: false,
      wholeWord: false,
    });
    const out = await redactPdf(bytes, {
      rects: matches.flatMap((m) => m.rects),
      dpi: 72,
    });
    expect(await occurrences(out.bytes, ID)).toBe(0);
  }, 60_000);

  it("Remove: the matched field and comment are taken out, the rest of the page kept", async () => {
    const bytes = await filledPdf();
    const index = await readRedactText(bytes, legacy);
    const { matches } = findTextMatches(index, ID, {
      matchCase: false,
      wholeWord: false,
    });
    const out = await redactPdfByRemoval(
      bytes,
      {
        rects: matches.flatMap((m) => m.rects),
        verify: matches,
        loadReader: legacy,
      },
      { decodeJpeg: null },
    );
    expect(out.verified).toBe(2);
    expect(await occurrences(out.bytes, ID)).toBe(0);
    const doc = await PDFDocument.load(out.bytes);
    // The other field, which was not chosen, is still a live field.
    expect(
      doc
        .getForm()
        .getFields()
        .map((f) => f.getName()),
    ).toEqual(["applicant.email"]);
    expect(await occurrences(out.bytes, EMAIL)).toBeGreaterThan(0);
  }, 60_000);
});
