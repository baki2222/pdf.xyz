// @vitest-environment node
/**
 * EPUB to PDF without a browser: the bounded ZIP, the package chain, the
 * refusals, and what the engine hands Chromium — each against books BUILT by
 * `@/tests/epub-fixtures`. The real-Chromium half is `epub.chromium.test.ts`.
 *
 * Every refusal is also checked to happen BEFORE Chromium: the runner stand-in
 * counts its calls, and a refusal that still rendered is a failure.
 */
import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import {
  bookDocuments,
  epubRefusalMessage,
  fixedLayoutPrintParams,
  runEpubToPdf,
  type EpubRenderDeps,
} from "./engine";
import {
  chapterUrl,
  entryPathOfUrl,
  openEpub,
  resolveInBook,
  type EpubBook,
} from "./package";
import { openBoundedZip, ZipEntryError } from "./zip";
import {
  EPUB_MAX_ENTRIES,
  EPUB_MAX_ENTRY_RATIO,
  EPUB_MAX_SPINE_ITEMS,
  EPUB_MAX_UNPACKED_BYTES,
} from "./native-config";
import { DEFAULT_EPUB_RENDER_OPTIONS } from "@/lib/jobs/epub-render-options";
import { HTML_DOCUMENT_URL } from "../html-render/document-url";
import { RenderTimeoutError } from "../html-render/engine";
import { RenderMemoryError } from "../html-render/memory-watch";
import {
  docxNamedEpub,
  drmBook,
  EPUB_IDENTIFIER,
  epub2Book,
  epub3Book,
  escapingSpineBook,
  fixedLayoutBook,
  fontObfuscatedBook,
  manyNotesBook,
  obfuscatedRealFontBook,
  oflFontBytes,
  zipBombBook,
} from "@/tests/epub-fixtures";

function open(bytes: Uint8Array): EpubBook {
  const opened = openEpub(bytes);
  if (!opened.ok) throw new Error(`refused: ${opened.refusal.kind}`);
  return opened.book;
}

/** A runner stand-in: one tiny PDF per document, and a call count. */
function counting() {
  let calls = 0;
  const deps: EpubRenderDeps = {
    chromium: {
      renderPackage: async (pkg) => {
        calls += 1;
        const { PDFDocument } = await import("pdf-lib");
        return Promise.all(
          pkg.documents.map(async () => {
            const doc = await PDFDocument.create();
            doc.addPage([300, 400]);
            return doc.save();
          }),
        );
      },
    },
    limits: { maxInputBytes: 50 * 1024 * 1024 },
  };
  return { deps, calls: () => calls };
}

async function refusalOf(bytes: Uint8Array) {
  const { deps, calls } = counting();
  const run = await runEpubToPdf(bytes, deps);
  expect(run.ok).toBe(false);
  expect(calls(), "a refused book still reached Chromium").toBe(0);
  return run as Extract<typeof run, { ok: false }>;
}

describe("paths inside the book", () => {
  it("resolves relative, encoded and dotted references within the root", () => {
    expect(resolveInBook("OEBPS/Text/", "../Images/a%20b.png")).toBe(
      "OEBPS/Images/a b.png",
    );
    expect(resolveInBook("OEBPS/", "./Text/c.xhtml#frag")).toBe(
      "OEBPS/Text/c.xhtml",
    );
    expect(resolveInBook("OEBPS/", "/META-INF/container.xml")).toBe(
      "META-INF/container.xml",
    );
  });

  it("REFUSES a reference that climbs above the root — never clamps it", () => {
    expect(resolveInBook("OEBPS/", "../../outside.xhtml")).toBeNull();
    expect(resolveInBook("", "../x")).toBeNull();
    // Encoded dots and slashes are decoded BEFORE the dots are applied.
    expect(resolveInBook("OEBPS/", "%2e%2e%2f%2e%2e%2fx")).toBeNull();
    expect(resolveInBook("a/", "..%2F..%2Fx")).toBeNull();
    // Not paths at all.
    expect(resolveInBook("", "https://example.com/x")).toBeNull();
    expect(resolveInBook("", "file:///etc/passwd")).toBeNull();
    expect(resolveInBook("", "a\\..\\b")).toBeNull();
  });

  it("a URL is served only at the synthetic origin, and its decoded path may not escape", () => {
    expect(entryPathOfUrl(`${HTML_DOCUMENT_URL}OEBPS/a.css`)).toBe(
      "OEBPS/a.css",
    );
    expect(entryPathOfUrl(`${HTML_DOCUMENT_URL}a%2F..%2F..%2Fx`)).toBeNull();
    expect(entryPathOfUrl("https://example.com/OEBPS/a.css")).toBeNull();
    expect(entryPathOfUrl(chapterUrl("OEBPS/Text/a b.xhtml"))).toBe(
      "OEBPS/Text/a b.xhtml",
    );
  });
});

describe("the bounded ZIP", () => {
  it("refuses more entries than the limit, before inflating anything", async () => {
    const zip = new JSZip();
    zip.file("mimetype", "application/epub+zip", { compression: "STORE" });
    for (let i = 0; i < EPUB_MAX_ENTRIES; i++) zip.file(`f${i}`, "");
    const bytes = await zip.generateAsync({ type: "uint8array" });
    expect(openBoundedZip(bytes)).toMatchObject({
      ok: false,
      refusal: { kind: "bomb", limit: "entries" },
    });
    // Control: one fewer is opened.
    zip.remove(`f${EPUB_MAX_ENTRIES - 1}`);
    const fewer = await zip.generateAsync({ type: "uint8array" });
    expect(openBoundedZip(fewer).ok).toBe(true);
  });

  it("refuses a file that grows past the ratio, and opens one just under it", async () => {
    const bomb = openBoundedZip(await zipBombBook());
    expect(bomb).toMatchObject({
      ok: false,
      refusal: { kind: "bomb", limit: "ratio" },
    });
    // Control: the same book without the bomb opens.
    expect(openBoundedZip(await epub3Book()).ok).toBe(true);
  });

  it("refuses more unpacked bytes than the limit, summed from the directory", async () => {
    const bytes = await epub3Book();
    // Declare one entry's unpacked size as the whole limit: the sum crosses it.
    const patched = patchDeclaredSize(
      bytes,
      "OEBPS/content.opf",
      EPUB_MAX_UNPACKED_BYTES,
    );
    expect(openBoundedZip(patched)).toMatchObject({
      ok: false,
      refusal: { kind: "bomb", limit: "unpacked" },
    });
  });

  it("a file whose directory understates its size is never inflated past it", async () => {
    const bytes = await epub3Book();
    const lying = patchDeclaredSize(bytes, "OEBPS/content.opf", 10);
    const opened = openBoundedZip(lying);
    if (!opened.ok) throw new Error("expected the directory to open");
    expect(() => opened.zip.read("OEBPS/content.opf")).toThrow(ZipEntryError);
    // And the book is refused, as unreadable, before Chromium.
    const run = await refusalOf(lying);
    expect(run).toMatchObject({
      kind: "refused",
      refusal: { kind: "no_package" },
    });
  });

  it("a chapter whose directory understates its size is refused, not printed as a 404", async () => {
    const lying = patchDeclaredSize(
      await epub3Book(),
      "OEBPS/Text/m-ch.xhtml",
      10,
    );
    const run = await refusalOf(lying);
    expect(run).toMatchObject({
      kind: "refused",
      refusal: { kind: "unreadable" },
    });
  });
});

/** Rewrite one entry's declared unpacked size in the central directory. */
function patchDeclaredSize(
  bytes: Uint8Array,
  name: string,
  size: number,
): Uint8Array {
  const out = new Uint8Array(bytes);
  const view = new DataView(out.buffer);
  const want = new TextEncoder().encode(name);
  for (let i = 0; i + 46 < out.length; i++) {
    if (view.getUint32(i, true) !== 0x02014b50) continue;
    const nameLength = view.getUint16(i + 28, true);
    const entry = out.subarray(i + 46, i + 46 + nameLength);
    if (entry.length === want.length && entry.every((c, k) => c === want[k])) {
      view.setUint32(i + 24, size, true);
      return out;
    }
  }
  throw new Error(`no central entry ${name}`);
}

describe("opening a book", () => {
  it("EPUB 3: spine order (not file or manifest order), nav outline, title, types", async () => {
    const book = open(await epub3Book());
    expect(book.chapters.map((c) => c.path)).toEqual([
      "OEBPS/Text/m-ch.xhtml",
      "OEBPS/Text/z-ch.xhtml",
      "OEBPS/Text/a-ch.xhtml",
    ]);
    expect(book.title).toBe("The Lanternfly Proof");
    expect(book.language).toBe("en");
    expect(book.tocSource).toBe("nav");
    expect(
      book.toc.map((e) => [
        e.title,
        e.chapter,
        e.children.map((c) => [c.title, c.chapter]),
      ]),
    ).toEqual([
      ["Part One Quillfeather", 0, []],
      [
        "Later parts",
        1,
        [
          ["Part Two Marrowgate", 1],
          ["Part Three Zephyrine", 2],
        ],
      ],
    ]);
    expect(
      book.serve(`${HTML_DOCUMENT_URL}OEBPS/Styles/book.css`)?.contentType,
    ).toBe("text/css");
    expect(
      book.serve(`${HTML_DOCUMENT_URL}OEBPS/Images/blue.png`)?.contentType,
    ).toBe("image/png");
    expect(book.serve(chapterUrl("OEBPS/Text/m-ch.xhtml"))?.contentType).toBe(
      "application/xhtml+xml",
    );
    expect(book.serve(`${HTML_DOCUMENT_URL}OEBPS/nope.css`)).toBeNull();
  });

  it("EPUB 2: the NCX is the outline, nested", async () => {
    const book = open(await epub2Book());
    expect(book.tocSource).toBe("ncx");
    expect(book.chapters.map((c) => c.path)).toEqual(["one.html", "two.html"]);
    expect(
      book.toc.map((e) => [e.title, e.chapter, e.children.length]),
    ).toEqual([
      ["Part One Quillfeather", 0, 1],
      ["Part Two Marrowgate", 1, 0],
    ]);
  });

  it("a DRM'd book is refused, with the DRM sentence, before Chromium", async () => {
    const run = await refusalOf(await drmBook());
    expect(run).toMatchObject({ kind: "refused", refusal: { kind: "drm" } });
    expect(run.message).toMatch(/protected by DRM/);
  });

  it("a rights file with one entry inside another is refused as protected", async () => {
    const xor = "http://www.idpf.org/2008/embedding";
    const entry = (inner: string) =>
      `<e:EncryptedData xmlns:e="http://www.w3.org/2001/04/xmlenc#"><e:EncryptionMethod Algorithm="${xor}"/><e:CipherData><e:CipherReference URI="a.otf"/></e:CipherData>${inner}</e:EncryptedData>`;
    const book = (inner: string) =>
      epub3Book({
        extra: {
          "META-INF/encryption.xml": `<encryption>${entry(inner)}</encryption>`,
        },
      });
    expect(await refusalOf(await book(entry("")))).toMatchObject({
      refusal: { kind: "drm" },
    });
    // The same two entries side by side are the obfuscated fonts of a normal book.
    expect(
      openEpub(
        await epub3Book({
          extra: {
            "META-INF/encryption.xml": `<encryption>${entry("")}${entry("")}</encryption>`,
          },
        }),
      ).ok,
    ).toBe(true);
  });

  it("a font-obfuscated book is NOT DRM: it opens, and the font is never served", async () => {
    const book = open(await fontObfuscatedBook());
    expect([...book.fontsLeftOut]).toEqual(["OEBPS/Fonts/body.otf"]);
    expect(book.serve(`${HTML_DOCUMENT_URL}OEBPS/Fonts/body.otf`)).toBeNull();
    // Control: the same path is served when it is not obfuscated.
    const plain = open(
      await epub3Book({ extra: { "OEBPS/Fonts/body.otf": new Uint8Array(8) } }),
    );
    expect(
      plain.serve(`${HTML_DOCUMENT_URL}OEBPS/Fonts/body.otf`),
    ).not.toBeNull();
    const { deps, calls } = counting();
    const run = await runEpubToPdf(await fontObfuscatedBook(), deps);
    expect(run.ok).toBe(true);
    expect(calls()).toBe(1);
    if (run.ok) expect(run.meta.fontsLeftOut).toBe(1);
  });

  it("a ZIP bomb is refused, before Chromium", async () => {
    const run = await refusalOf(await zipBombBook());
    expect(run).toMatchObject({
      kind: "refused",
      refusal: { kind: "bomb", limit: "ratio" },
    });
    expect(run.message).toContain(`${EPUB_MAX_ENTRY_RATIO} times`);
  });

  it("a .docx named .epub is refused by its CONTENTS, before Chromium", async () => {
    const run = await refusalOf(await docxNamedEpub());
    expect(run).toMatchObject({
      kind: "refused",
      refusal: { kind: "not_epub" },
    });
  });

  it("a spine reference that escapes the root is refused, and the file it reaches is never served", async () => {
    const run = await refusalOf(await escapingSpineBook());
    expect(run).toMatchObject({
      kind: "refused",
      refusal: { kind: "escapes_root" },
    });
    // The file the escape would have clamped to exists at the root of the ZIP.
    const zip = openBoundedZip(await escapingSpineBook());
    expect(zip.ok && zip.zip.has("outside.xhtml")).toBe(true);
  });

  it("too many chapters is refused with the number and the limit", async () => {
    const hrefs = Array.from(
      { length: EPUB_MAX_SPINE_ITEMS + 1 },
      () => "Text/m-ch.xhtml",
    );
    const run = await refusalOf(await epub3Book({ spineHrefs: hrefs }));
    expect(run).toMatchObject({
      kind: "refused",
      refusal: { kind: "too_many_chapters" },
    });
    expect(run.message).toContain(String(EPUB_MAX_SPINE_ITEMS));
    // Control: exactly the limit opens.
    expect(openEpub(await epub3Book({ spineHrefs: hrefs.slice(1) })).ok).toBe(
      true,
    );
  });

  it("a file over the ceiling is refused with the ceiling, before it is opened", async () => {
    const { deps, calls } = counting();
    const run = await runEpubToPdf(new Uint8Array(11), {
      ...deps,
      limits: { maxInputBytes: 10 },
    });
    expect(run).toMatchObject({ ok: false, kind: "too_large", limitBytes: 10 });
    expect(calls()).toBe(0);
  });
});

describe("what Chromium is asked to print", () => {
  it("reflowable chapters on the chosen paper; fixed-layout pages at their viewport, edge to edge, one page", async () => {
    const reflow = bookDocuments(
      open(await epub3Book()),
      DEFAULT_EPUB_RENDER_OPTIONS,
    );
    expect(reflow.map((d) => d.url)).toEqual([
      chapterUrl("OEBPS/Text/m-ch.xhtml"),
      chapterUrl("OEBPS/Text/z-ch.xhtml"),
      chapterUrl("OEBPS/Text/a-ch.xhtml"),
    ]);
    expect(reflow[0]!.printParams).toMatchObject({
      paperWidth: 148 / 25.4,
      paperHeight: 210 / 25.4,
      marginTop: 0.4,
      preferCSSPageSize: false,
    });
    const fixed = bookDocuments(
      open(await fixedLayoutBook()),
      DEFAULT_EPUB_RENDER_OPTIONS,
    );
    expect(fixed.map((d) => d.viewport)).toEqual([
      { width: 600, height: 800 },
      { width: 600, height: 800 },
    ]);
    expect(fixed[0]!.printParams).toEqual(
      fixedLayoutPrintParams({ width: 600, height: 800 }),
    );
    expect(fixed[0]!.printParams).toMatchObject({
      paperWidth: 6.25,
      pageRanges: "1",
      marginLeft: 0,
    });
  });

  it("joins the chapters in order, with the book's title and an outline", async () => {
    const { deps } = counting();
    const run = await runEpubToPdf(await epub3Book(), deps);
    if (!run.ok) throw new Error(run.message);
    expect(run.meta).toMatchObject({ chapters: 3, pages: 3, bookmarks: 4 });
    const { PDFDocument } = await import("pdf-lib");
    const doc = await PDFDocument.load(run.output);
    expect(doc.getTitle()).toBe("The Lanternfly Proof");
    expect(doc.getPageCount()).toBe(3);
  });

  it("every refusal has its own sentence, and each names what to do or why", () => {
    const kinds = [
      { kind: "not_epub" },
      { kind: "unreadable" },
      { kind: "bomb", limit: "entries" },
      { kind: "bomb", limit: "unpacked" },
      { kind: "bomb", limit: "ratio" },
      { kind: "drm" },
      { kind: "no_package" },
      { kind: "missing_item" },
      { kind: "escapes_root" },
      { kind: "no_chapters" },
      { kind: "too_many_chapters", count: 999 },
    ] as const;
    const messages = kinds.map((k) => epubRefusalMessage(k));
    expect(new Set(messages).size).toBe(kinds.length);
    expect(messages[2]).toContain(EPUB_MAX_ENTRIES.toLocaleString("en-US"));
    expect(messages[3]).toContain(
      `${EPUB_MAX_UNPACKED_BYTES / 1024 / 1024} MB`,
    );
  });
});

describe("competitor audit 2026-11-06: the whole book, its fonts, its author", () => {
  it("epub-to-pdf#3: a linear='no' item is printed AFTER the reading order, not dropped and not in place", async () => {
    const book = open(await epub3Book({ nonLinearNotes: true }));
    expect(book.chapters.map((c) => [c.path, c.linear])).toEqual([
      ["OEBPS/Text/m-ch.xhtml", true],
      ["OEBPS/Text/z-ch.xhtml", true],
      ["OEBPS/Text/a-ch.xhtml", true],
      ["OEBPS/Text/notes.xhtml", false],
    ]);
    // Positive control: a book without one has three chapters, all linear.
    const plain = open(await epub3Book());
    expect(plain.chapters.map((c) => c.linear)).toEqual([true, true, true]);
    // The engine counts it, and asks Chromium for it last.
    const { deps } = counting();
    const run = await runEpubToPdf(
      await epub3Book({ nonLinearNotes: true }),
      deps,
    );
    expect(run.ok && run.meta).toMatchObject({ chapters: 4, extraSections: 1 });
    expect(bookDocuments(book, DEFAULT_EPUB_RENDER_OPTIONS).at(-1)?.url).toBe(
      chapterUrl("OEBPS/Text/notes.xhtml"),
    );
  });

  it("epub-to-pdf#3: a non-linear item the spine also lists as linear prints once", async () => {
    const book = open(
      await epub3Book({
        nonLinearNotes: true,
        editOpf: (opf) =>
          opf.replace(
            `<itemref idref="notes" linear="no"/>`,
            `<itemref idref="notes" linear="no"/><itemref idref="notes"/>`,
          ),
      }),
    );
    expect(
      book.chapters.filter((c) => c.path === "OEBPS/Text/notes.xhtml"),
    ).toEqual([
      { path: "OEBPS/Text/notes.xhtml", viewport: null, linear: true },
    ]);
  });

  for (const method of ["idpf", "adobe"] as const)
    it(`epub-to-pdf#4: a font obfuscated with the ${method} method is served RESTORED, byte for byte`, async () => {
      const book = open(await obfuscatedRealFontBook(method));
      const served = book.serve(`${HTML_DOCUMENT_URL}OEBPS/Fonts/body.ttf`);
      expect(served).not.toBeNull();
      expect(
        Buffer.from(served!.body).equals(Buffer.from(oflFontBytes())),
      ).toBe(true);
      expect(book.fontsRestored).toBe(1);
      expect([...book.fontsLeftOut]).toEqual([]);
    });

  it("epub-to-pdf#4 controls: a font keyed to another identifier is left out, and an unknown algorithm is still DRM", async () => {
    const wrong = open(
      await obfuscatedRealFontBook(
        "adobe",
        "urn:uuid:00000000-0000-4000-8000-000000000000",
      ),
    );
    expect([...wrong.fontsLeftOut]).toEqual(["OEBPS/Fonts/body.ttf"]);
    expect(wrong.serve(`${HTML_DOCUMENT_URL}OEBPS/Fonts/body.ttf`)).toBeNull();
    expect(wrong.fontsRestored).toBe(0);
    const unknown = await refusalOf(
      await obfuscatedRealFontBook({
        algorithm: "http://example.org/2026/unknown-font-scramble",
      }),
    );
    expect(unknown).toMatchObject({
      kind: "refused",
      refusal: { kind: "drm" },
    });
  });

  it("epub-to-pdf#4: the Adobe method needs a UUID identifier; without one the font is left out, not guessed", async () => {
    // An ISBN, not a UUID: the Adobe key has nothing to come from.
    const book = open(
      await obfuscatedRealFontBook("adobe", undefined, (opf) =>
        opf.replace(/urn:uuid:[0-9a-f-]+/, "urn:isbn:9780000000002"),
      ),
    );
    expect([...book.fontsLeftOut]).toEqual(["OEBPS/Fonts/body.ttf"]);
  });

  it("epub-to-pdf#5: Author and Subject come from dc:creator and dc:subject, else dc:description", async () => {
    const book = open(
      await epub3Book({
        metadata:
          "<dc:creator>José Müller</dc:creator><dc:creator>Ana Ruiz</dc:creator><dc:subject>Field notes</dc:subject><dc:subject>Birds</dc:subject>",
      }),
    );
    expect(book.creator).toBe("José Müller, Ana Ruiz");
    expect(book.subject).toBe("Field notes, Birds");
    const described = open(
      await epub3Book({
        metadata:
          "<dc:description>  A short   book\n about birds. </dc:description>",
      }),
    );
    expect(described.subject).toBe("A short book about birds.");
    expect(described.creator).toBeNull();
    // Through the engine to the PDF's Info dictionary.
    const { deps } = counting();
    const run = await runEpubToPdf(
      await epub3Book({
        metadata: "<dc:creator>José Müller</dc:creator>",
      }),
      deps,
    );
    if (!run.ok) throw new Error(run.message);
    const { PDFDocument } = await import("pdf-lib");
    expect((await PDFDocument.load(run.output)).getAuthor()).toBe(
      "José Müller",
    );
  });
});

describe("wave 3 review: the cap, the Subject, the Author, the key", () => {
  it("epub-to-pdf#3: the chapter cap counts the READING ORDER; extras past it are left out and counted", async () => {
    // 3 chapters + 298 notes: on main the notes were skipped and the book
    // converted; counting them refused it as "301 chapter files".
    const full = open(await manyNotesBook(EPUB_MAX_SPINE_ITEMS - 2));
    expect(full.chapters.filter((c) => c.linear)).toHaveLength(3);
    expect(full.chapters).toHaveLength(EPUB_MAX_SPINE_ITEMS);
    expect(full.extraSectionsLeftOut).toBe(1);
    // Exactly at the cap: every note prints, none left out.
    const atCap = open(await manyNotesBook(EPUB_MAX_SPINE_ITEMS - 3));
    expect(atCap.chapters).toHaveLength(EPUB_MAX_SPINE_ITEMS);
    expect(atCap.extraSectionsLeftOut).toBe(0);
    // Through the engine: the counts the note is built from.
    const { deps } = counting();
    const run = await runEpubToPdf(
      await manyNotesBook(EPUB_MAX_SPINE_ITEMS - 2),
      deps,
    );
    if (!run.ok) throw new Error(run.message);
    expect(run.meta).toMatchObject({
      chapters: EPUB_MAX_SPINE_ITEMS,
      extraSections: EPUB_MAX_SPINE_ITEMS - 3,
      extraSectionsLeftOut: 1,
    });
  }, 60_000);

  it("epub-to-pdf#5: an escaped-HTML description becomes plain text, entities decoded", async () => {
    const book = open(
      await epub3Book({
        metadata:
          "<dc:description>&lt;p&gt;Tom &amp;amp; Jerry&amp;#8217;s &lt;b&gt;tale&lt;/b&gt;&lt;/p&gt;</dc:description>",
      }),
    );
    expect(book.subject).toBe("Tom & Jerry’s tale");
  });

  it("epub-to-pdf#5: the Author is the authors: illustrators, editors and translators are left out", async () => {
    const epub3 = open(
      await epub3Book({
        metadata:
          "<dc:creator>Ann Author</dc:creator>" +
          '<dc:creator id="i">Ivan Illustrator</dc:creator>' +
          '<meta refines="#i" property="role" scheme="marc:relators">ill</meta>' +
          '<dc:creator id="a2">Bea Writer</dc:creator>' +
          '<meta refines="#a2" property="role">aut</meta>',
      }),
    );
    expect(epub3.creator).toBe("Ann Author, Bea Writer");
    const epub2 = open(
      await epub3Book({
        metadata:
          '<dc:creator opf:role="aut">Ann Author</dc:creator>' +
          '<dc:creator opf:role="edt">Ed Editor</dc:creator>' +
          '<dc:creator opf:role="trl">Tia Translator</dc:creator>',
      }),
    );
    expect(epub2.creator).toBe("Ann Author");
    // Only other roles: kept, rather than no Author at all.
    const onlyEditor = open(
      await epub3Book({
        metadata: '<dc:creator opf:role="edt">Ed Editor</dc:creator>',
      }),
    );
    expect(onlyEditor.creator).toBe("Ed Editor");
  });

  it("epub-to-pdf#5: an OPF 2 package that wraps its Dublin Core in <dc-metadata> still gets an Author", async () => {
    const book = open(
      await epub3Book({
        editOpf: (opf) =>
          opf
            .replace(
              "<dc:identifier",
              "<dc-metadata><dc:creator>Wrapped Author</dc:creator><dc:identifier",
            )
            .replace(
              "<dc:language>en</dc:language>",
              "<dc:language>en</dc:language></dc-metadata>",
            ),
      }),
    );
    expect(book.title).toBe("The Lanternfly Proof");
    expect(book.creator).toBe("Wrapped Author");
  });

  for (const method of ["idpf", "adobe"] as const)
    it(`epub-to-pdf#4: a <dc-metadata> package still keys its ${method} font (the identifier is read deep too)`, async () => {
      // Verify review: identifiers were read from direct children of
      // <metadata> only, so a wrapped package's font had no key and was
      // left out while a reader would show it.
      const wrap = (opf: string) =>
        opf
          .replace("<dc:identifier", "<dc-metadata><dc:identifier")
          .replace(
            "<dc:language>en</dc:language>",
            "<dc:language>en</dc:language></dc-metadata>",
          );
      const book = open(await obfuscatedRealFontBook(method, undefined, wrap));
      expect({
        restored: book.fontsRestored,
        leftOut: book.fontsLeftOut.size,
      }).toEqual({ restored: 1, leftOut: 0 });
      // Health: the wrapper really landed around the identifier.
      const probe = wrap(
        `<metadata><dc:identifier id="x">i</dc:identifier><dc:language>en</dc:language></metadata>`,
      );
      expect(probe).toContain("<dc-metadata><dc:identifier");
      expect(probe).toContain("</dc:language></dc-metadata>");
    });

  it("epub-to-pdf#4: the IDPF key drops white space INSIDE the identifier (OCF 4.2)", async () => {
    const spaced = `urn:uuid:12345678-1234-4234-${String.fromCharCode(10)}   8234-123456789abc`;
    // The fixture keys the font with its own white-space removal; the
    // package carries the identifier WITH the space and the line break.
    const book = open(
      await obfuscatedRealFontBook("idpf", spaced, (opf) =>
        opf.replace(EPUB_IDENTIFIER, spaced),
      ),
    );
    expect(book.fontsRestored).toBe(1);
    expect([...book.fontsLeftOut]).toEqual([]);
    // Health: the identifier really has inner white space in the package.
    expect(spaced).toContain(" ");
    expect(
      spaced.split(" ").join("").split(String.fromCharCode(10)).join(""),
    ).toBe(EPUB_IDENTIFIER);
  });
});

describe("a package with a tag its writer never closed", () => {
  // Written as HTML writes it: every later sibling then nests inside it.
  const META = '<meta name="cover" content="cv">';

  async function fixedLayoutWith(tag: string): Promise<EpubBook> {
    const zip = await JSZip.loadAsync(await fixedLayoutBook());
    const opf = await zip.file("OEBPS/content.opf")!.async("string");
    const next = opf.replace("<dc:title>", `${tag}<dc:title>`);
    expect(next.length).toBe(opf.length + tag.length);
    zip.file("OEBPS/content.opf", next);
    return open(await zip.generateAsync({ type: "uint8array" }));
  }

  it("is still a fixed-layout book, at the size it declares", async () => {
    for (const tag of ["", META, META + META]) {
      const book = await fixedLayoutWith(tag);
      expect(book.fixedLayout, tag).toBe(true);
      expect(book.chapters[0]!.viewport).toEqual({ width: 600, height: 800 });
    }
  });

  it("still tells its author from its illustrator", async () => {
    const people =
      '<dc:creator id="w">Ann Writer</dc:creator>' +
      '<dc:creator id="i">Ivan Illustrator</dc:creator>' +
      '<meta refines="#w" property="role">aut</meta>' +
      '<meta refines="#i" property="role">ill</meta>';
    for (const tag of ["", META])
      expect(open(await epub3Book({ metadata: tag + people })).creator).toBe(
        "Ann Writer",
      );
  });

  it("still finds an author, a subject and a font's key inside one of their own kind", async () => {
    const book = open(
      await epub3Book({
        metadata:
          '<dc:creator opf:role="edt"><dc:creator opf:role="aut">Ann Writer</dc:creator></dc:creator>' +
          "<dc:subject>Birds<dc:subject>Owls</dc:subject></dc:subject>",
      }),
    );
    expect(book.creator).toBe("Ann Writer");
    expect(book.subject).toBe("BirdsOwls, Owls");
    for (const method of ["idpf", "adobe"] as const) {
      const keyed = open(
        await obfuscatedRealFontBook(method, undefined, (opf) =>
          opf.replace(
            "<dc:identifier",
            "<dc:identifier>an older number<dc:identifier",
          ),
        ),
      );
      expect(keyed.fontsRestored, method).toBe(1);
    }
  });

  it("keys its fonts by the identifier the package names, wherever that stands", async () => {
    for (const id of ["", ' id="other"']) {
      const other = `<dc:identifier${id}>an older number</dc:identifier>`;
      const second = (opf: string) =>
        opf.replace("<dc:identifier", `${other}<dc:identifier`);
      // The last one is what some programs do: they key by the first.
      for (const from of [undefined, "an older number"]) {
        const book = open(await obfuscatedRealFontBook("idpf", from, second));
        expect(book.fontsRestored, `${id} ${from}`).toBe(1);
      }
      const neither = await obfuscatedRealFontBook("idpf", "another", second);
      expect(open(neither).fontsLeftOut.size).toBe(1);
    }
  });
});

/**
 * Until 2026-12-28 the time limit was recognised by "timed out" anywhere in
 * the message, so a browser that failed for another reason with those words
 * in it was blamed on the book, for good.
 */
describe("the limits of the print", () => {
  const failing = (error: Error) =>
    epub2Book().then((book) =>
      runEpubToPdf(book, {
        chromium: { renderPackage: () => Promise.reject(error) },
      }),
    );

  it("the time limit is known by its class, and only by it", async () => {
    expect(await failing(new RenderTimeoutError(120_000))).toEqual({
      ok: false,
      kind: "timeout",
      message:
        "This book took longer than 120 seconds to print, the most one conversion may take, so nothing was converted. Split it into parts with an e-book editor and convert each one.",
    });
    expect(
      await failing(new Error("Chromium HTML rendering failed: timed out")),
    ).toMatchObject({ kind: "failed" });
  });

  it("the memory limit is the book's too", async () => {
    expect(await failing(new RenderMemoryError(1))).toMatchObject({
      kind: "timeout",
      message: expect.stringMatching(/^This book needed more memory/),
    });
  });
});
