// @native-canvas
import { createRequire } from "node:module";
import { realpathSync } from "node:fs";
import JSZip from "jszip";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_HTML_RENDER_OPTIONS } from "@/lib/jobs/html-render-options";
import { DEFAULT_WEBPAGE_CAPTURE_OPTIONS } from "@/lib/jobs/webpage-capture-options";
import { appendEditsAsUpdate } from "@/lib/pdf/editor/append-update";
import { typedSignatureObject } from "@/lib/pdf/editor/typed-signature";
import { exportEditedPdf } from "@/lib/pdf/editor-export";
import { extractPages, mergePdfs, rotatePages } from "@/lib/pdf/engine";
import { redactPdfByRemoval } from "@/lib/pdf/redact-remove";
import { epub3Book, solidPng } from "@/tests/epub-fixtures";
import { pdfAsRead, pdfObjects } from "@/tests/printed-pdf";
import { SVG_CORPUS, svgBytes } from "@/tests/svg-corpus";
import { runEpubToPdf } from "../epub/engine";
import { runSvgToPdf } from "../svg-to-pdf/engine";
import { createDrawingPrinter } from "../svg-to-pdf/render";
import { translatePdfRenderConfig } from "../translate/native";
import { renderTranslationPdf } from "../translate/pdf-render";
import { CdpConnection } from "./cdp";
import { runHtmlToPdf, runWebpageToPdf } from "./engine";
import { createNativeChromiumPdfRunner, resolveOnPath } from "./native";
import { resolveNativeHtmlRenderConfig } from "./native-config";
import { findChromium } from "./test-chromium";

/**
 * Every tool that prints with Chromium, on a real one: what comes out of its
 * ENGINE is packed, and reads as the bytes Chromium itself sent
 * (`IO.read`, recorded on their way in). `pack.test.ts` holds the packer to
 * files no Chromium writes; this holds it to those it does, so a Chromium
 * that writes another shape turns this red instead of sending large files.
 */
const BIN = findChromium(resolveOnPath);
const encoded = (s: string) => new TextEncoder().encode(s);
const page = (body: string, head = "") =>
  encoded(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Packed</title>${head}</head><body>${body}</body></html>`,
  );
const PICTURE = `data:image/png;base64,${Buffer.from(solidPng()).toString("base64")}`;
const BREAK = '<p style="break-after:page"></p>';
const rows = (n: number) =>
  `<table>${Array.from({ length: n }, (_, i) => `<tr><th>Row ${i}</th><td>${i * 7}</td><td>item</td></tr>`).join("")}</table>`;

/** A picture with see-through parts, as each format a page may hold. */
const painted = (() => {
  // pdf.js's own canvas: no package of ours names it.
  const { createCanvas } = createRequire(
    realpathSync("node_modules/pdfjs-dist/package.json"),
  )("@napi-rs/canvas") as {
    createCanvas: (
      w: number,
      h: number,
    ) => {
      getContext: (kind: "2d") => CanvasRenderingContext2D;
      toBuffer: (type: string) => Buffer;
    };
  };
  const canvas = createCanvas(60, 40);
  const draw = canvas.getContext("2d");
  draw.fillStyle = "rgba(200,30,30,.5)";
  draw.fillRect(5, 5, 40, 30);
  return (type: string) =>
    `data:image/${type};base64,${canvas.toBuffer(`image/${type}`).toString("base64")}`;
})();

/** What prints as an uploaded file, by what it puts into the PDF. */
const FILES: Record<string, Uint8Array> = {
  "one page of words": page("<h1>Heading</h1><p>One paragraph of words.</p>"),
  "an empty page": page(""),
  "a table on many pages": page(rows(300)),
  "links out and inside": page(
    `<a href="https://outside.example/?a=(1)&b=%5C">out</a> <a href="#end">jump</a>${BREAK}<h2 id="end">End</h2>`,
  ),
  pictures: page(
    `<img alt="A blue square (24 px)" src="${PICTURE}" width="90"><div style="width:90px;height:90px;background:url(${PICTURE})"></div>`,
  ),
  "Bengali, Arabic, Chinese and emoji": page(
    "<p lang=bn>আমার সোনার বাংলা</p><p lang=ar dir=rtl>مرحبا بالعالم</p><p lang=zh>你好，世界</p><p>Å é ß 😀</p>",
  ),
  "form fields": page(
    '<form><label>Name <input value="Ada (L.)"></label><input type=checkbox checked><select><option>One</select><textarea>two\nlines</textarea></form>',
  ),
  "drawings and gradients": page(
    '<svg width=200 height=100><defs><linearGradient id=g><stop stop-color=red /><stop offset=1 stop-color=blue /></linearGradient></defs><rect width=200 height=60 fill="url(#g)" opacity=.5 /><text y=90>In a drawing</text></svg><div style="width:90px;height:40px;box-shadow:0 0 9px #333;border-radius:8px">Box</div>',
  ),
  "pages of two sizes": page(
    `<p>Tall</p><p style="page:wide">Wide</p>`,
    "<style>@page wide{size:A5 landscape}</style>",
  ),
  "lists, a figure and a nested table": page(
    "<ol><li>One<ul><li>In it</li></ul></li><li>Two</li></ol><figure><table><tr><td><table><tr><td>Deep</td></tr></table></td></tr></table><figcaption>Words</figcaption></figure>",
  ),
  "a JPEG, a WebP and a see-through PNG": page(
    `<img alt=a src="${painted("jpeg")}"><img alt=b src="${painted("webp")}"><img alt=c style="opacity:.6" src="${painted("png")}">`,
  ),
  "Devanagari, Thai, Hebrew, upright Japanese and joined emoji": page(
    '<p lang=hi>क्षत्रिय दुनिया</p><p lang=th>สวัสดี</p><p lang=he dir=rtl>שלום <b>עולם</b></p><p lang=ja style="writing-mode:vertical-rl;height:80px">縦書き</p><p>👩‍👩‍👧</p>',
  ),
  "the format's own words in a link, a picture's words and the text": page(
    `<h1>endobj 5 0 obj</h1><p>stream endstream xref startxref 0 %%EOF trailer &lt;&lt;/Size 3&gt;&gt;</p><a href="https://x.example/endobj%0Aendstream?q=(5 0 obj)&r=)(\\">startxref</a><img alt="endobj\nstream\nxref )(\\ &gt;&gt;" src="${PICTURE}">`,
  ),
  "named places with brackets, and a mail link": page(
    `<h1 id="a (b)">One</h1><a href="#z">to z</a><a href="mailto:a@b.example">mail</a><a href="https://o.example/ü?ß#(">o</a>${BREAK}<h1 id=z>Z</h1><a href="#a (b)">up</a>`,
  ),
  "a page of 3 cm": page(
    "<b>i</b>",
    "<style>@page{size:30mm 20mm;margin:1mm}</style>",
  ),
  "a page of 5 m": page(
    "<b>i</b>",
    "<style>@page{size:5m 5m;margin:1mm}</style>",
  ),
  "words at the head and foot of each page": page(
    `<p>One</p>${BREAK}<p>Two</p>`,
    "<style>@page{@top-center{content:'Head (' counter(page) ')'}@bottom-left{content:'foot'}}</style>",
  ),
  "blends, masks, blur and turning colours": page(
    `<div style="width:90px;height:60px;background:conic-gradient(red,blue)"></div><div style="width:90px;height:60px;background:radial-gradient(#ff08,#00f4);mix-blend-mode:multiply"></div><div style="width:60px;height:60px;background:#0a0;mask:url(${painted("png")})"></div><p style="filter:blur(2px)">Blurred</p><p>Sharp</p>`,
  ),
  "a pattern, a clip and a canvas": page(
    '<svg width=200 height=80><defs><pattern id=p width=8 height=8 patternUnits=userSpaceOnUse><circle r=3 cx=4 cy=4 /></pattern><clipPath id=c><circle r=30 cx=40 cy=40 /></clipPath></defs><rect width=90 height=80 fill="url(#p)" clip-path="url(#c)" /></svg><canvas id=k width=50 height=50></canvas><script>k.getContext("2d").fillRect(3,3,30,30)</script>',
  ),
  "outlined letters, small capitals and reading aids": page(
    '<p style="-webkit-text-stroke:1px red;color:transparent;font-size:40px">Out</p><p style="font-variant:small-caps;letter-spacing:3px">caps</p><ruby>漢<rt>kan</rt></ruby><math><mfrac><mi>a</mi><mn>2</mn></mfrac></math>',
  ),
  "columns, a list of terms and named parts": page(
    `<div style="columns:3;height:120px">${"word ".repeat(200)}</div><dl><dt>d<dd>e</dl><p role=heading aria-level=2 aria-label="endobj (">aria</p><table><caption>Cap</caption><thead><tr><th scope=col colspan=2 id=h>H</thead><tr><td headers=h>1<td>2</table>`,
  ),
  "a title in many alphabets": encoded(
    "<!doctype html><title>Ω 中文 আমার ( \\) 🎉 ਊ 圊 ⠊ 䀊 ⠨ 尨</title><p>x",
  ),
  "a title with brackets": encoded(
    "<!doctype html><title>A (b) \\ &lt;&lt;c&gt;&gt; শিরোনাম endobj</title><p>endstream endobj 1 0 obj</p>",
  ),
};

/** The bytes of each print, as Chromium sent them. */
const sent: Buffer[] = [];
/** What the browser said when it was asked how many elements a page has. */
const counted: unknown[] = [];
const send = CdpConnection.prototype.send;

describe.skipIf(!BIN)(
  `packed prints, on ${BIN ?? "no Chromium"}`,
  { timeout: 60_000 },
  () => {
    beforeAll(() => {
      let pieces: Buffer[] = [];
      CdpConnection.prototype.send = async function <T>(
        this: CdpConnection,
        ...args: Parameters<typeof send>
      ): Promise<T> {
        const answer = await send.apply(this, args);
        const [method, params] = args;
        if (method === "IO.read") {
          const { data, base64Encoded, eof } = answer as {
            data: string;
            base64Encoded?: boolean;
            eof: boolean;
          };
          pieces.push(Buffer.from(data, base64Encoded ? "base64" : "utf8"));
          if (eof) {
            sent.push(Buffer.concat(pieces));
            pieces = [];
          }
        } else if (String(params?.expression).includes("getElementsByTagName"))
          counted.push(
            (answer as { result?: { value?: unknown } }).result?.value,
          );
        return answer as T;
      };
    });
    afterAll(() => {
      CdpConnection.prototype.send = send;
    });

    const config = resolveNativeHtmlRenderConfig({
      PDFXYZ_CHROMIUM_BIN: BIN ?? undefined,
    });
    const seams = {
      fileExists: () => true,
      resolveOnPath: () => true,
      network: {
        resolve: async () => [{ address: "93.184.215.14", family: 4 as const }],
        fetch: async () => ({
          status: 200,
          rawHeaders: ["Content-Type", "text/html; charset=utf-8"],
          body: page(
            `<h1>First</h1><a href="https://outside.example/">out</a>${BREAK}<h2>Second</h2><h3>Under it</h3>${rows(40)}`,
          ),
        }),
      },
    };
    const chromium = createNativeChromiumPdfRunner(config, seams);
    const last = () => new Uint8Array(sent.at(-1)!);
    const isPacked = (pdf: Uint8Array) =>
      Buffer.from(pdf).includes("/ObjStm") &&
      Buffer.from(pdf).subarray(-400).includes("startxref");

    /** Packed, smaller, and the same to a reader as what Chromium sent. */
    async function held(output: Uint8Array) {
      const raw = last();
      expect(isPacked(raw)).toBe(false);
      expect(isPacked(output)).toBe(true);
      expect(output.length).toBeLessThan(raw.length);
      const [was, is] = [await pdfAsRead(raw), await pdfAsRead(output)];
      expect(is.read).toEqual(was.read);
      expect(is.ink.length).toBeGreaterThan(0);
      expect(is.ink.every((page, i) => page.equals(was.ink[i]!))).toBe(true);
      const objects = (await pdfObjects(output)).objects;
      expect(objects).toMatchObject((await pdfObjects(raw)).objects);
      return is.read;
    }

    it.each(Object.keys(FILES))("HTML: %s", async (name) => {
      const run = await runHtmlToPdf(FILES[name]!, { chromium });
      if (!run.ok) throw new Error(run.message);
      const read = await held(run.output);
      // The tags are there to be lost.
      if (name !== "an empty page")
        expect(read.marks).toMatchObject({ Marked: true });
      if (name === "a table on many pages")
        expect(read.pages.length).toBeGreaterThan(5);
      if (name === "links out and inside")
        expect(read.pages[0]!.annotations).toHaveLength(2);
    });

    it("asks the browser how many elements the page has, whatever the page names its own", async () => {
      counted.length = 0;
      // Our script runs in a world of its own, where a form's name hides nothing.
      await runHtmlToPdf(page('<form name="getElementsByTagName"><b>2</b>'), {
        chromium,
      });
      // html, head, meta, title, body, form, b.
      expect(counted).toEqual([7]);
    });

    it("our own tools do with a packed print what they do with Chromium's", async () => {
      const run = await runHtmlToPdf(FILES["links out and inside"]!, {
        chromium,
      });
      if (!run.ok) throw new Error(run.message);
      const signed = async (bytes: Uint8Array) => {
        const { bytes: edited } = await exportEditedPdf(bytes, [
          typedSignatureObject("t", 0, 60, 80, 300, "Ada", "print"),
        ]);
        const out = await appendEditsAsUpdate(bytes, edited);
        // Added to the end: what a signature there covers is untouched.
        expect(Buffer.from(out).subarray(0, bytes.length)).toEqual(
          Buffer.from(bytes),
        );
        expect(out.length).toBeGreaterThan(bytes.length);
        return out;
      };
      const tools: Record<string, (b: Uint8Array) => Promise<Uint8Array>> = {
        merge: (b) => mergePdfs([b, b]),
        "extract pages": (b) => extractPages(b, [1]),
        rotate: (b) => rotatePages(b, [0], 90),
        redact: async (b) =>
          (
            await redactPdfByRemoval(b, {
              rects: [{ page: 1, x: 20, y: 20, width: 200, height: 60 }],
            })
          ).bytes,
        "sign and add to the end": signed,
      };
      for (const [name, tool] of Object.entries(tools)) {
        const [was, is] = [await tool(last()), await tool(run.output)];
        const [before, after] = [
          await pdfAsRead(was, 1),
          await pdfAsRead(is, 1),
        ];
        // The time of the edit is each one's own.
        const dated = { ModDate: "", CreationDate: "" };
        expect(
          { ...after.read, info: { ...after.read.info, ...dated } },
          name,
        ).toEqual({ ...before.read, info: { ...before.read.info, ...dated } });
        expect(after.ink[0]!.equals(before.ink[0]!), name).toBe(true);
      }
    });

    it.each([
      ["a page", () => runHtmlToPdf(FILES["one page of words"]!, { chromium })],
      ["a chapter", async () => runEpubToPdf(await epub3Book(), { chromium })],
    ])(
      "%s whose process crashes fails at once, not at the time limit",
      async (_, run) => {
        const recording = CdpConnection.prototype.send;
        CdpConnection.prototype.send = function (
          this: CdpConnection,
          ...[method, params, session]: Parameters<typeof recording>
        ) {
          return method === "Page.printToPDF"
            ? recording.call(this, "Page.crash", {}, session)
            : recording.call(this, method, params, session);
        } as typeof recording;
        try {
          expect(await run()).toMatchObject({ ok: false, kind: "failed" });
        } finally {
          CdpConnection.prototype.send = recording;
        }
      },
    );

    it("HTML: a ZIP, and one long page", async () => {
      const zip = new JSZip();
      zip.file(
        "index.html",
        "<link rel=stylesheet href=a.css><p class=a>Zipped",
      );
      zip.file("a.css", ".a{color:#c00}");
      const run = await runHtmlToPdf(
        await zip.generateAsync({ type: "uint8array" }),
        { chromium },
        { ...DEFAULT_HTML_RENDER_OPTIONS, onePage: true },
      );
      if (!run.ok) throw new Error(run.message);
      expect((await held(run.output)).pages).toHaveLength(1);
    });

    it("webpage: with bookmarks and the address at its foot", async () => {
      const run = await runWebpageToPdf(
        "https://public.example/report",
        { chromium },
        undefined,
        undefined,
        { ...DEFAULT_WEBPAGE_CAPTURE_OPTIONS, stamp: true },
      );
      if (!run.ok) throw new Error(run.message);
      const { outline } = await held(run.output);
      expect(outline.map(({ title }: { title: string }) => title)).toEqual([
        "First",
      ]);
    });

    /*
     * These three do not go through the packer: pdf-lib writes their PDF anew
     * from what Chromium printed (to join the chapters or drawings, or to give
     * the translation its title), and packs it itself.
     */
    it("a book, a drawing and a translation come out packed too", async () => {
      const book = await runEpubToPdf(await epub3Book(), { chromium });
      if (!book.ok) throw new Error(book.message);
      expect(isPacked(book.output)).toBe(true);
      // Its chapters are printed without the tags that joining would drop.
      expect(isPacked(last())).toBe(false);
      expect((await pdfAsRead(last())).read.marks).toBeNull();

      const drawing = await runSvgToPdf(
        [{ name: "a.svg", bytes: svgBytes(SVG_CORPUS[0]!.svg) }],
        { printer: createDrawingPrinter(chromium, config) },
      );
      if (!drawing.ok) throw new Error(drawing.message);
      expect(isPacked(drawing.output)).toBe(true);

      let stamped: Uint8Array | undefined;
      await renderTranslationPdf({
        chromium: createNativeChromiumPdfRunner(
          translatePdfRenderConfig(config),
          seams,
        ),
        input: {
          sourceName: "a.pdf",
          target: "fr",
          parts: [
            {
              kind: "body",
              text: "# Un titre\n\nDes mots.",
              pages: [1],
              chosen: [],
            },
          ],
        } as never,
        readBack: async (bytes) => {
          stamped = bytes;
          return "";
        },
      });
      expect(isPacked(stamped!)).toBe(true);
      expect((await pdfAsRead(stamped!)).read.marks).toMatchObject({
        Marked: true,
      });
    });
  },
);
