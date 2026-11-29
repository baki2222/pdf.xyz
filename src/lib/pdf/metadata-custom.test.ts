/**
 * Audit wave 2, edit-pdf-metadata#4: the Info dictionary's OTHER fields.
 *
 * Until this test a file's custom entries (Company, SourceModified, a
 * document-management id) were invisible: kept by an edit, deleted unseen by
 * "Remove all metadata". They are now read, listed, editable, removable, and
 * new ones can be added — read back here by pdf-lib from the SAVED bytes, key
 * by key. The batch path (an edit with no `custom`) leaves them as they are;
 * a non-text entry (/Trapped is a name) is never touched; and the XMP packet
 * a save writes is the same with or without custom fields.
 */
import {
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
  decodePDFRawStream,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  readPdfMetadata,
  writePdfMetadata,
  type PdfMetadata,
} from "./metadata";

const STANDARD = [
  "Title",
  "Author",
  "Subject",
  "Keywords",
  "Creator",
  "Producer",
  "CreationDate",
  "ModDate",
];

async function companyPdf(withXmp = false): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.addPage([200, 200]);
  doc.setTitle("Quarterly report");
  const info = doc.context.lookup(doc.context.trailerInfo.Info) as PDFDict;
  info.set(PDFName.of("Company"), PDFString.of("Acme Ltd"));
  info.set(PDFName.of("SourceModified"), PDFHexString.fromText("D:20240101"));
  info.set(PDFName.of("Trapped"), PDFName.of("False"));
  if (withXmp) {
    const stream = doc.context.stream(
      new TextEncoder().encode(
        '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?><x:xmpmeta xmlns:x="adobe:ns:meta/"></x:xmpmeta><?xpacket end="w"?>',
      ),
      { Type: "Metadata", Subtype: "XML" },
    );
    doc.catalog.set(PDFName.of("Metadata"), doc.context.register(stream));
  }
  return doc.save();
}

async function infoOf(bytes: Uint8Array): Promise<Map<string, string>> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const info = doc.context.lookup(doc.context.trailerInfo.Info) as PDFDict;
  const out = new Map<string, string>();
  for (const [key, value] of info.entries()) {
    const name = key.decodeText();
    out.set(
      name,
      value instanceof PDFString || value instanceof PDFHexString
        ? value.decodeText()
        : value.toString(),
    );
  }
  return out;
}

async function xmpOf(bytes: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const stream = doc.catalog.lookup(PDFName.of("Metadata")) as PDFRawStream;
  return new TextDecoder().decode(decodePDFRawStream(stream).decode());
}

const valuesOf = async (bytes: Uint8Array): Promise<PdfMetadata> => {
  const r = await readPdfMetadata(bytes);
  return {
    title: r.title,
    author: r.author,
    subject: r.subject,
    keywords: r.keywords,
    creator: r.creator,
    producer: r.producer,
    creationDate: r.creationDate,
    modificationDate: r.modificationDate,
  };
};

describe("edit-pdf-metadata#4: custom Info fields are listed, edited, removed and added", () => {
  it("lists the text fields beyond the standard eight, in the file's order, and no name entry", async () => {
    const reading = await readPdfMetadata(await companyPdf());
    expect(reading.custom).toEqual([
      { key: "Company", value: "Acme Ltd" },
      { key: "SourceModified", value: "D:20240101" },
    ]);
  });

  it("an edit with custom fields saves exactly those, beside the standard ones", async () => {
    const bytes = await companyPdf();
    const result = await writePdfMetadata(bytes, {
      kind: "edit",
      values: { ...(await valuesOf(bytes)), author: "Jo" },
      custom: [
        { key: "Company", value: "Beta Inc" },
        { key: "Department", value: "Legal" },
      ],
    });
    const info = await infoOf(result.bytes);
    const extra = [...info.keys()].filter(
      (k) => !STANDARD.includes(k) && k !== "Trapped",
    );
    expect(extra).toEqual(["Company", "Department"]);
    expect(info.get("Company")).toBe("Beta Inc");
    expect(info.get("Department")).toBe("Legal");
    expect(info.has("SourceModified")).toBe(false);
    // Standard fields as before; the name entry untouched.
    expect(info.get("Title")).toBe("Quarterly report");
    expect(info.get("Author")).toBe("Jo");
    expect(info.get("Trapped")).toBe("/False");
    // What the result reports is read back from the saved file.
    expect(result.saved.custom).toEqual([
      { key: "Company", value: "Beta Inc" },
      { key: "Department", value: "Legal" },
    ]);
  });

  it("an empty value removes a field, and every custom field can go", async () => {
    const bytes = await companyPdf();
    const result = await writePdfMetadata(bytes, {
      kind: "edit",
      values: await valuesOf(bytes),
      custom: [{ key: "Company", value: "  " }],
    });
    const info = await infoOf(result.bytes);
    expect(info.has("Company")).toBe(false);
    expect(info.has("SourceModified")).toBe(false);
    expect(result.saved.custom).toEqual([]);
  });

  it("BATCH PATH: an edit with no custom list leaves the custom fields as they were", async () => {
    const bytes = await companyPdf();
    const result = await writePdfMetadata(bytes, {
      kind: "edit",
      values: { ...(await valuesOf(bytes)), title: "New" },
    });
    const info = await infoOf(result.bytes);
    expect(info.get("Company")).toBe("Acme Ltd");
    expect(info.get("SourceModified")).toBe("D:20240101");
  });

  it("refuses a standard field's name, a repeated name, and a name with characters a PDF name cannot hold plainly", async () => {
    const bytes = await companyPdf();
    const values = await valuesOf(bytes);
    for (const custom of [
      [{ key: "Title", value: "x" }],
      [{ key: "Trapped", value: "x" }],
      [
        { key: "Team", value: "a" },
        { key: "Team", value: "b" },
      ],
      [{ key: "a/b", value: "x" }],
    ])
      await expect(
        writePdfMetadata(bytes, { kind: "edit", values, custom }),
        JSON.stringify(custom),
      ).rejects.toThrow(/field name/i);
  });

  it("XMP: the packet a save writes is the same with or without custom fields", async () => {
    const bytes = await companyPdf(true);
    const values = await valuesOf(bytes);
    const plain = await writePdfMetadata(bytes, { kind: "edit", values });
    const custom = await writePdfMetadata(bytes, {
      kind: "edit",
      values,
      custom: [{ key: "Company", value: "Beta Inc" }],
    });
    expect(plain.replacedXmp).toBe(true);
    expect(await xmpOf(custom.bytes)).toBe(await xmpOf(plain.bytes));
  });

  it("Remove all metadata still drops the custom fields with the rest", async () => {
    const result = await writePdfMetadata(await companyPdf(), {
      kind: "remove-all",
    });
    expect(result.saved.custom).toEqual([]);
  });
});

/**
 * Review of lane w4 (2026-11-29): the first version checked EVERY name the
 * editor sent, including the ones it had only read from the file. The editor
 * always sends the whole list, so a file that already held /Société, a name
 * with two spaces, or /Rev(2) could not have even its Title changed. Names
 * read from the file now pass through untouched; only names the user typed
 * are checked, and those may use any letters, not only ASCII.
 */
async function oddNamesPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.addPage([200, 200]);
  doc.setTitle("Old title");
  const info = doc.context.lookup(doc.context.trailerInfo.Info) as PDFDict;
  // pdf-lib writes each char below 256 as one byte: /Soci#E9t#E9.
  info.set(PDFName.of("Société"), PDFString.of("Acme SA"));
  info.set(PDFName.of("Client  Name"), PDFString.of("Jo"));
  info.set(PDFName.of("Rev(2)"), PDFString.of("b"));
  info.set(PDFName.of("Empty"), PDFString.of(""));
  // The UTF-8 bytes of "Fecha creación", as a PDF writer following the
  // spec stores a name: /Fecha#20creaci#C3#B3n.
  const utf8 = String.fromCharCode(
    ...new TextEncoder().encode("Fecha creación"),
  );
  info.set(PDFName.of(utf8), PDFString.of("2024"));
  return doc.save();
}

async function rawKeys(bytes: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const info = doc.context.lookup(doc.context.trailerInfo.Info) as PDFDict;
  return info
    .keys()
    .map((k) => k.asString())
    .filter((k) => !STANDARD.includes(k.slice(1)));
}

describe("edit-pdf-metadata#4 (review): fields read from the file are never re-checked", () => {
  it("reads a UTF-8 name as its text", async () => {
    const reading = await readPdfMetadata(await oddNamesPdf());
    expect(reading.custom.map((f) => f.key)).toEqual([
      "Société",
      "Client  Name",
      "Rev(2)",
      "Empty",
      "Fecha creación",
    ]);
  });

  it("a Title change saves, and every field read from the file is kept byte for byte, an empty one included", async () => {
    const bytes = await oddNamesPdf();
    const reading = await readPdfMetadata(bytes);
    const before = await rawKeys(bytes);
    const result = await writePdfMetadata(bytes, {
      kind: "edit",
      values: { ...(await valuesOf(bytes)), title: "New title" },
      custom: reading.custom,
    });
    expect(result.saved.title).toBe("New title");
    expect(await rawKeys(result.bytes)).toEqual(before);
    expect(result.saved.custom).toEqual(reading.custom);
  });

  it("changing the value of a field read from the file replaces it in place, with no second copy", async () => {
    const bytes = await oddNamesPdf();
    const reading = await readPdfMetadata(bytes);
    const result = await writePdfMetadata(bytes, {
      kind: "edit",
      values: await valuesOf(bytes),
      custom: reading.custom.map((f) =>
        f.key === "Société" || f.key === "Fecha creación"
          ? { ...f, value: "changed" }
          : f,
      ),
    });
    expect(await rawKeys(result.bytes)).toEqual(await rawKeys(bytes));
    const saved = new Map(result.saved.custom.map((f) => [f.key, f.value]));
    expect(saved.get("Société")).toBe("changed");
    expect(saved.get("Fecha creación")).toBe("changed");
  });

  // Verify of lane w4: the pass-through covered only a field whose name AND
  // value were unchanged, so changing or clearing the value of /Rev(2) or
  // "Client  Name" was refused over a name the user never typed. Every name
  // the file already holds is now skipped by the name check, whatever its
  // value.
  it("changing or clearing the value of a field with an odd name read from the file saves", async () => {
    const bytes = await oddNamesPdf();
    const reading = await readPdfMetadata(bytes);
    const changed = await writePdfMetadata(bytes, {
      kind: "edit",
      values: await valuesOf(bytes),
      custom: reading.custom.map((f) =>
        f.key === "Rev(2)"
          ? { ...f, value: "c" }
          : f.key === "Client  Name"
            ? { ...f, value: "Jo Smith" }
            : f,
      ),
    });
    expect(await rawKeys(changed.bytes)).toEqual(await rawKeys(bytes));
    const saved = new Map(changed.saved.custom.map((f) => [f.key, f.value]));
    expect(saved.get("Rev(2)")).toBe("c");
    expect(saved.get("Client  Name")).toBe("Jo Smith");

    const cleared = await writePdfMetadata(bytes, {
      kind: "edit",
      values: await valuesOf(bytes),
      custom: reading.custom.map((f) =>
        f.key === "Rev(2)" ? { ...f, value: "" } : f,
      ),
    });
    expect(cleared.saved.custom.map((f) => f.key)).not.toContain("Rev(2)");
    expect(cleared.saved.custom.map((f) => f.key)).toContain("Client  Name");
  });

  it("a NEW name may use any letters, and reads back as the same text", async () => {
    const bytes = await companyPdf();
    const result = await writePdfMetadata(bytes, {
      kind: "edit",
      values: await valuesOf(bytes),
      custom: [
        { key: "Prüfer", value: "A" },
        { key: "作者 名前", value: "B" },
      ],
    });
    expect(result.saved.custom).toEqual([
      { key: "Prüfer", value: "A" },
      { key: "作者 名前", value: "B" },
    ]);
  });

  it("a name the user typed is still checked: two spaces, brackets, a slash", async () => {
    const bytes = await oddNamesPdf();
    const reading = await readPdfMetadata(bytes);
    const values = await valuesOf(bytes);
    for (const key of ["New  Name", "Rev(3)", "a/b", "Tab\there"])
      await expect(
        writePdfMetadata(bytes, {
          kind: "edit",
          values,
          custom: [...reading.custom, { key, value: "x" }],
        }),
        key,
      ).rejects.toThrow(/field name/i);
  });
});
