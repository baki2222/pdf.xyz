// @vitest-environment jsdom
// @native-canvas
/**
 * PDF to HTML and PDF to EPUB from the PDF to the file, on a real PDF drawn
 * by pdf.js, and read back with parsers that share no code with the writers:
 * the browser's XML parser (jsdom), and the reader EPUB to PDF opens books
 * with, which walks mimetype, container, package, spine and nav itself.
 */
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  guidePdf,
  HOSTILE_BOOKMARK,
  HOSTILE_LINE,
  HOSTILE_TITLE,
  type GuideOptions,
} from "../../../e2e/reflow-fixture";
import { openEpub, type EpubBook } from "@/lib/workers/epub/package";
import {
  HTML_CSP,
  pdfToHtml,
  writeHtml,
  type PdfToHtmlOptions,
} from "./pdf-to-html";
import {
  chapterEntries,
  chaptersOf,
  pdfToEpub,
  type PdfToEpubOptions,
} from "./pdf-to-epub";
import type { ReflowDocument } from "./reflow-document";
import { escapeText } from "./reflow-markup";
import { languageTag, readForReflow } from "./reflow-read";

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
  ) =>
    tag.toLowerCase() === "canvas"
      ? napi.createCanvas(1, 1)
      : createElement(tag, options)) as typeof document.createElement);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const parse = (markup: string, type: DOMParserSupportedType) => {
  const doc = new DOMParser().parseFromString(markup, type);
  expect(doc.querySelector("parsererror")?.textContent ?? "").toBe("");
  return doc;
};

async function html(
  guide: GuideOptions = {},
  options: Partial<PdfToHtmlOptions> = {},
) {
  const result = await pdfToHtml(await guidePdf(guide), {
    sourceName: "guide.pdf",
    pictures: true,
    pageMarks: false,
    removeRepeatedLines: true,
    ...options,
  });
  const text = result.file ? await result.file.text() : "";
  return { result, text };
}

/** The page as XML, so a tag this file did not write cannot hide. */
const asXml = (text: string) =>
  parse(
    text
      .replace("<!DOCTYPE html>\n", "")
      .replace("<html", '<html xmlns="http://www.w3.org/1999/xhtml"'),
    "application/xhtml+xml",
  );

const words = (el: Element | null | undefined) =>
  el?.textContent?.replace(/\s+/g, " ").trim();

const tagsOf = (doc: Document) =>
  [...new Set([...doc.querySelectorAll("*")].map((el) => el.localName))].sort();

const attributesOf = (doc: Document) =>
  [
    ...new Set(
      [...doc.querySelectorAll("*")].flatMap((el) =>
        [...el.attributes].map((a) => a.name),
      ),
    ),
  ].filter((name) => /^on|^style$/.test(name));

const ALLOWED_TAGS = new Set(
  "html head meta title style link body main section nav div span h1 h2 h3 h4 h5 h6 p ul ol li table thead tbody tr th td figure img a em strong".split(
    " ",
  ),
);

describe("PDF to HTML", () => {
  it("writes headings, paragraphs, lists, a table, emphasis and links, in order", async () => {
    const { result, text } = await html();
    const doc = asXml(text);
    expect(
      [...doc.querySelectorAll("h1,h2")].map(
        (h) => `${h.localName} ${words(h)}`,
      ),
    ).toEqual(["h1 Harbour Work", "h2 Tools", "h2 Safety", "h2 Forms"]);
    // A word broken at a line end is whole, and the emphasis is markup.
    const first = doc.querySelector("p")!;
    expect(words(first)).toBe(
      "Read this guide before you go out on the water, and keep a copy in the wheelhouse. It holds short rules for the crew and one example of each form that the harbour master asks for.",
    );
    expect(words(first.querySelector("strong"))).toBe("short rules");
    expect(words(first.querySelector("em"))).toBe("harbour master");
    // A sentence over the page break is one paragraph, with no footer in it.
    expect([...doc.querySelectorAll("p")].map(words)).toContain(
      "The skipper signs the log at the end of each trip and hands it to the harbour office, where it is kept for one year and then moved to the town archive. A copy stays on board.",
    );
    expect(doc.documentElement.textContent).not.toMatch(/Page \d of 4/);
    expect([...doc.querySelectorAll("ul li")].map(words)).toEqual([
      "A bucket and a line of ten metres",
      "A lamp with fresh batteries",
    ]);
    expect(doc.querySelector("ol")!.getAttribute("start")).toBe("3");
    expect([...doc.querySelectorAll("ol li")].map(words)).toEqual([
      "Check the fuel.",
      "Check the radio.",
    ]);
    expect([...doc.querySelectorAll("thead th[scope=col]")].map(words)).toEqual(
      ["Boat", "Length", "Crew"],
    );
    expect([...doc.querySelectorAll("tbody tr")].map(words)).toEqual([
      "Tern9 m3",
      "Gull12 m5",
      "Skua15 m6",
    ]);
    expect(result).toMatchObject({ tableCount: 1, linkCount: 5, pageCount: 4 });
  });

  it("links to the web and to places in the file, and each place is there", async () => {
    const { text } = await html();
    const doc = asXml(text);
    const links = [...doc.querySelectorAll("a")].map((a) => [
      words(a),
      a.getAttribute("href")!,
    ]);
    expect(links[0]).toEqual([
      "tide tables",
      "https://example.com/tides?day=1&zone=a",
    ]);
    const target = (i: number) =>
      words(doc.getElementById(links[i]![1]!.slice(1)));
    expect([links[1]![0], target(1)]).toEqual(["last part", "Forms"]);
    // The whole list line is the link in the PDF, its number too.
    expect([links[2]![0], target(2)]).toEqual(["Check the fuel.", "Safety"]);
    // The place is inside a sentence that began a page earlier.
    expect([links[3]![0], target(3)]).toEqual([
      "office",
      expect.stringMatching(/^The skipper signs.*town archive/),
    ]);
    expect([links[4]![0], target(4)]).toEqual(["list of tools", "Tools"]);
    const ids = [...doc.querySelectorAll("[id]")].map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("holds the pictures where they were, and not the logo on every page", async () => {
    const { result, text } = await html();
    const doc = asXml(text);
    const figures = [...doc.querySelectorAll("figure")];
    expect(figures).toHaveLength(2);
    expect(result).toMatchObject({ pictureCount: 2, picturesLeftOut: 0 });
    expect(words(figures[0]!.nextElementSibling)).toMatch(/^Figure 1 shows/);
    expect(words(figures[1]!.previousElementSibling)).toMatch(/^Wear a jacket/);
    const image = figures[0]!.querySelector("img")!;
    expect(image.getAttribute("src")).toMatch(
      /^data:image\/(png|jpeg);base64,/,
    );
    // 144 points is 192 CSS pixels.
    expect(image.getAttribute("width")).toBe("192");
    // Kept, the logo is on each of the four pages.
    const all = asXml((await html({}, { removeRepeatedLines: false })).text);
    expect(all.querySelectorAll("figure")).toHaveLength(6);
  });

  it("the picture is the one the page shows", async () => {
    const { text } = await html();
    const src = asXml(text).querySelector("img")!.getAttribute("src")!;
    const { loadImage } = createRequire(
      requireHere.resolve("pdfjs-dist/package.json"),
    )("@napi-rs/canvas") as {
      loadImage(data: Buffer): Promise<{ width: number; height: number }>;
    };
    const image = await loadImage(Buffer.from(src.split(",")[1]!, "base64"));
    expect(image.width).toBeGreaterThanOrEqual(400);
    const canvas = napi.createCanvas(image.width, image.height);
    const ctx = canvas.getContext("2d")!;
    ctx.drawImage(image as unknown as CanvasImageSource, 0, 0);
    const at = (x: number, y: number) => [
      ...ctx.getImageData(
        Math.floor(x * image.width),
        Math.floor(y * image.height),
        1,
        1,
      ).data,
    ];
    // Red grows to the right, green grows down, blue is 40 throughout.
    const [near, far] = [at(0.1, 0.1), at(0.9, 0.9)];
    for (const channel of [0, 1]) {
      expect(Math.abs(near[channel]! - 25)).toBeLessThan(14);
      expect(Math.abs(far[channel]! - 230)).toBeLessThan(14);
    }
    expect(Math.abs(near[2]! - 40)).toBeLessThan(14);
  });

  it("the two choices change the file: page markers on, pictures off", async () => {
    const marked = asXml((await html({}, { pageMarks: true })).text);
    expect([...marked.querySelectorAll(".page")].map(words)).toEqual([
      "Page 1",
      "Page 2",
      "Page 3",
      "Page 4",
    ]);
    const { text, result } = await html({}, { pictures: false });
    expect(asXml(text).querySelectorAll("img,.page")).toHaveLength(0);
    expect(result.pictureCount).toBe(0);
  });

  it("every character of a hostile PDF is text", async () => {
    const { text } = await html({ hostile: true, bookmarks: true });
    const doc = asXml(text);
    expect(tagsOf(doc).filter((tag) => !ALLOWED_TAGS.has(tag))).toEqual([]);
    expect(attributesOf(doc)).toEqual([]);
    expect(doc.title).toBe(HOSTILE_TITLE);
    expect([...doc.querySelectorAll("p")].map(words)).toContain(HOSTILE_LINE);
    const links = [...doc.querySelectorAll("a")].map((a) => ({
      text: words(a),
      href: a.getAttribute("href")!,
    }));
    expect(links.map((l) => l.text)).not.toContain("trap");
    expect(links.find((l) => l.text === "quoted address")?.href).toBe(
      "https://example.com/?q=%22%3E%3Cscript%3Ealert(4)%3C/script%3E",
    );
    for (const { href } of links) expect(href).toMatch(/^(https?:|mailto:|#)/);
    // The HTML parser, which is the one a browser runs, reads the same.
    const loose = parse(text, "text/html");
    expect(tagsOf(loose).filter((tag) => !ALLOWED_TAGS.has(tag))).toEqual([]);
    expect(
      loose
        .querySelector('meta[http-equiv="Content-Security-Policy"]')
        ?.getAttribute("content"),
    ).toBe(HTML_CSP);
  });

  it("writes no other kind of link even when one gets past the reader", async () => {
    // The reader leaves these out too; the writer does not lean on it.
    const input = await readForReflow(await guidePdf(), {
      pictures: false,
      removeRepeated: true,
    });
    const [link] = input.text.pages[0]!.links!;
    for (const url of [
      "javascript:alert(1)",
      "data:text/html,<b>",
      "file:///C:/a.txt",
    ]) {
      const { file } = await writeHtml(
        {
          ...input,
          text: {
            ...input.text,
            pages: input.text.pages.map((page) => ({
              ...page,
              links: [{ ...link!, url }],
            })),
          },
        },
        { sourceName: "a.pdf", pageMarks: false, removeRepeatedLines: true },
      );
      const doc = asXml(await file!.text());
      expect(doc.querySelectorAll('a:not([href^="#"])'), url).toHaveLength(0);
      expect(doc.documentElement.textContent).toContain("tide tables");
    }
  });

  it("states the PDF's language, and nothing when it has none it can read", async () => {
    const { text } = await html();
    expect(asXml(text).documentElement.getAttribute("lang")).toBe("en-GB");
    expect(languageTag('en"><script>')).toBeNull();
    expect(languageTag("bn")).toBe("bn");
  });

  it("a scan gives no file, so the page can point to OCR", async () => {
    const { result } = await html({ scan: true });
    expect(result.file).toBeNull();
  });
});

async function epub(
  guide: GuideOptions = {},
  options: Partial<PdfToEpubOptions> = {},
) {
  const result = await pdfToEpub(await guidePdf(guide), {
    sourceName: "guide.pdf",
    title: "Harbour & Sea",
    author: "Ada <Marsh>",
    language: "en-GB",
    pictures: true,
    removeRepeatedLines: true,
    ...options,
  });
  const bytes = new Uint8Array(await result.file!.arrayBuffer());
  const opened = openEpub(bytes);
  if (!opened.ok) throw new Error(JSON.stringify(opened.refusal));
  return { result, bytes, book: opened.book };
}

const read = (book: EpubBook, path: string) =>
  new TextDecoder().decode(book.zip.read(path)!);
const chapter = (book: EpubBook, path: string) =>
  parse(read(book, path), "application/xhtml+xml");

/** Every href in the book, as [from, to file, fragment]. */
function innerLinks(book: EpubBook): [string, string, string][] {
  const files = [...book.chapters.map((c) => c.path), "EPUB/nav.xhtml"];
  return files.flatMap((from) =>
    [...chapter(book, from).querySelectorAll("a")]
      .map((a) => a.getAttribute("href")!)
      .filter((href) => !/^[a-z]+:/.test(href))
      .map((href): [string, string, string] => {
        const [file, fragment = ""] = href.split("#");
        return [from, `EPUB/${file}`, fragment];
      }),
  );
}

describe("PDF to EPUB", () => {
  it("is a ZIP whose first bytes name it: mimetype first, stored, no extra field", async () => {
    const { bytes } = await epub();
    const view = new DataView(bytes.buffer);
    expect(view.getUint32(0, true)).toBe(0x04034b50);
    expect(view.getUint16(8, true)).toBe(0);
    expect(view.getUint16(28, true)).toBe(0);
    expect(new TextDecoder().decode(bytes.slice(30, 58))).toBe(
      "mimetypeapplication/epub+zip",
    );
  });

  it("the manifest names every file once, each is there, and nothing else is", async () => {
    const { book } = await epub();
    const opf = parse(read(book, "EPUB/package.opf"), "application/xml");
    const items = [...opf.getElementsByTagName("item")];
    const hrefs = items.map((item) => `EPUB/${item.getAttribute("href")}`);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    const ids = items.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(
      [
        ...hrefs,
        "EPUB/package.opf",
        "META-INF/container.xml",
        "mimetype",
      ].sort(),
    ).toEqual([...book.zip.names].sort());
    expect(
      items.filter((i) => i.getAttribute("properties") === "nav"),
    ).toHaveLength(1);
    for (const ref of opf.getElementsByTagName("itemref"))
      expect(ids).toContain(ref.getAttribute("idref"));
    // Every picture a chapter shows is one of the files.
    const shown = book.chapters.flatMap(({ path }) =>
      [...chapter(book, path).querySelectorAll("img")].map(
        (img) => `EPUB/${img.getAttribute("src")}`,
      ),
    );
    expect(shown).toHaveLength(2);
    for (const src of shown) expect(hrefs).toContain(src);
  });

  it("carries the title, the author and the language as typed", async () => {
    const { book } = await epub();
    expect(book.title).toBe("Harbour & Sea");
    expect(book.creator).toBe("Ada <Marsh>");
    expect(book.language).toBe("en-GB");
    const blank = await epub({}, { title: " ", author: "", language: "" });
    expect(blank.book.title).toBe("guide");
    expect(blank.book.creator).toBeNull();
    expect(blank.book.language).toBe("und");
  });

  it("takes its contents and chapters from the bookmarks", async () => {
    const { book, result } = await epub({ bookmarks: true });
    expect(result.contentsFrom).toBe("bookmarks");
    expect(book.tocSource).toBe("nav");
    expect(book.toc.map((e) => e.title)).toEqual([
      "Welcome aboard",
      "What to carry",
      "Staying safe",
      "Paperwork",
    ]);
    // Each opens its own file, and the file starts with its heading.
    expect(
      book.toc.map((e) =>
        words(
          chapter(book, book.chapters[e.chapter]!.path).querySelector("h1,h2"),
        ),
      ),
    ).toEqual(["Harbour Work", "Tools", "Safety", "Forms"]);
  });

  it("takes them from the headings where there are no bookmarks", async () => {
    const { book, result } = await epub();
    expect(result.contentsFrom).toBe("headings");
    expect(book.toc.map((e) => e.title)).toEqual(["Harbour Work"]);
    expect(book.toc[0]!.children.map((e) => e.title)).toEqual([
      "Tools",
      "Safety",
      "Forms",
    ]);
    // The one top heading is the book's title, so the next level is cut too.
    expect(book.chapters).toHaveLength(4);
  });

  it("every link inside the book opens a place that is there", async () => {
    for (const bookmarks of [true, false]) {
      const { book } = await epub({ bookmarks });
      const links = innerLinks(book);
      // Four in the text, four contents entries, four pages.
      expect(links).toHaveLength(12);
      for (const [from, file, id] of links)
        expect(
          chapter(book, file).getElementById(id),
          `${from} -> ${file}#${id}`,
        ).not.toBeNull();
    }
  });

  it("keeps a sentence whole over a page break, with only an unseen page mark in it", async () => {
    const { book } = await epub({ bookmarks: true });
    const all = book.chapters.map(({ path }) => chapter(book, path));
    const texts = all.flatMap((doc) => [...doc.querySelectorAll("p")]);
    const joined = texts.find((p) => /^The skipper signs/.test(words(p)!))!;
    expect(words(joined)).toMatch(/then moved to the town archive\./);
    expect(joined.querySelector("span")!.getAttribute("aria-label")).toBe("3");
    expect(words(texts[0])).toContain("one example of each form");
    for (const doc of all)
      expect(doc.documentElement.textContent).not.toMatch(/Page \d of 4/);
  });

  it("every character of a hostile PDF is text, in every file", async () => {
    const { book } = await epub(
      { hostile: true, bookmarks: true },
      { title: HOSTILE_TITLE, author: HOSTILE_BOOKMARK, language: '"><x' },
    );
    expect(book.title).toBe(HOSTILE_TITLE);
    expect(book.creator).toBe(HOSTILE_BOOKMARK);
    expect(book.language).toBe("und");
    expect(book.toc[1]!.title).toBe(HOSTILE_BOOKMARK);
    for (const path of [
      ...book.chapters.map((c) => c.path),
      "EPUB/nav.xhtml",
    ]) {
      const doc = chapter(book, path);
      expect(tagsOf(doc).filter((tag) => !ALLOWED_TAGS.has(tag))).toEqual([]);
      expect(attributesOf(doc)).toEqual([]);
      for (const a of doc.querySelectorAll("a"))
        expect(a.getAttribute("href")).toMatch(
          /^(https?:|mailto:|chapter-\d+\.xhtml(#|$))/,
        );
    }
  });
});

describe("chapters", () => {
  const paragraph = (i: number, length: number) => ({
    id: `b${i}`,
    kind: "paragraph" as const,
    inline: [{ text: "x".repeat(length), bold: false, italic: false }],
  });
  const doc = (count: number, length: number): ReflowDocument => ({
    blocks: Array.from({ length: count }, (_, i) => paragraph(i, length)),
    anchors: new Map([["b2", 2]]),
    contents: [{ title: "Later", place: "b2", children: [] }],
    contentsFrom: "headings",
    linkCount: 0,
    tableCount: 0,
    pictureCount: 0,
    removedLineCount: 0,
    fromTheRight: false,
  });

  it("what comes before the first entry is a chapter of its own", () => {
    expect(
      chaptersOf(doc(5, 10), "Book").map((c) => [c.title, c.blocks.length]),
    ).toEqual([
      ["Book", 2],
      ["Later", 3],
    ]);
  });

  it("a long chapter goes on in more files, and no block is lost", () => {
    const chapters = chaptersOf(doc(20, 100), "Book", 500);
    expect(chapters.length).toBeGreaterThan(4);
    expect(chapters.flatMap((c) => c.blocks)).toHaveLength(20);
  });

  it("one entry over the whole book is not the only chapter", () => {
    const leaf = (title: string) => ({ title, place: title, children: [] });
    const top = { title: "Book", place: "a", children: [leaf("b"), leaf("c")] };
    expect(chapterEntries([top]).map((e) => e.title)).toEqual([
      "Book",
      "b",
      "c",
    ]);
  });
});

it("a character XML cannot hold is left out, and the rest is kept", () => {
  const bad = [0x00, 0x08, 0x0b, 0x1f, 0x7f, 0x9f, 0xd800, 0xfffe, 0xffff];
  for (const code of bad)
    expect(escapeText(`a${String.fromCharCode(code)}b`)).toBe("ab");
  const emoji = String.fromCodePoint(0x1f6a4);
  expect(escapeText(`${emoji}<"'&>`)).toBe(`${emoji}&lt;&quot;&#39;&amp;&gt;`);
});
