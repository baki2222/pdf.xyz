import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { Page } from "@playwright/test";
import {
  drawRasterImage,
  embedRasterImage,
} from "../../src/lib/pdf/raster-image";

/**
 * Fixture generators for the in-browser tool proofs. Every input is synthesized
 * per run — never a committed sample and never a user document — following the
 * same rule `scripts/worker-prove-tools.ts` states for the worker proofs.
 *
 * Each page carries two things on purpose:
 *  - a MARKER line (`pageMarker(label, n)`) that content assertions can look
 *    for, so "the right pages, in the right order" is checkable after any
 *    structural operation;
 *  - a solid black rectangle, so raster outputs (PNG/JPG renders, redact,
 *    grayscale) contain ink a pixel count can see. A blank-but-well-formed
 *    render — the exact shape of the historical `wasmUrl` defect — fails the
 *    ink assertion instead of passing on file magic alone.
 */

/** The marker line drawn on page `n` (1-based) of a fixture labelled `label`. */
export function pageMarker(label: string, n: number): string {
  return `${label}::page-${n}`;
}

export interface TextPdfOptions {
  pages?: number;
  /** Page size in points. Defaults to 320x240 (fast to rasterize). */
  size?: [number, number];
  /** Extra body lines drawn under the marker on every page. */
  bodyLines?: string[];
  /** Save without object streams (bloats the file so a repack shrinks it). */
  unoptimized?: boolean;
  /**
   * Draw saturated red and blue blocks instead of the black one. Required by
   * the grayscale proof: the default fixture is already achromatic, so
   * "the output has no colour" would be true of it before the tool ran.
   */
  colorful?: boolean;
  /**
   * The Info dictionary's /Title. Unset by default, as pdf-lib writes none.
   * The grayscale proof sets it: its output is titled after the source's own
   * title, a branch that is only exercised when the source has one.
   */
  title?: string;
}

/** An axis-aligned rectangle in PDF points, bottom-left origin. */
export interface PointRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where {@link makeTextPdf} draws its solid black block on a page of `size`.
 * Exported so a proof that reasons about "the fixture's own ink" (redact-pdf
 * does: its default box sits over this block) locates it from the one
 * definition the fixture draws with, instead of a copy of the numbers.
 */
export function inkBlockRect([w, h]: [number, number]): PointRect {
  return { x: w * 0.1, y: h * 0.15, width: w * 0.5, height: h * 0.35 };
}

/** A valid multi-page PDF with per-page marker text and an ink rectangle. */
export async function makeTextPdf(
  label: string,
  {
    pages = 2,
    size = [320, 240],
    bodyLines = [],
    unoptimized,
    colorful,
    title,
  }: TextPdfOptions = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  if (title !== undefined) doc.setTitle(title);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage(size);
    const [w, h] = size;
    page.drawText(pageMarker(label, i + 1), {
      x: 20,
      y: h - 40,
      size: 14,
      font,
    });
    bodyLines.forEach((line, j) => {
      page.drawText(line, { x: 20, y: h - 64 - j * 16, size: 10, font });
    });
    // Ink for raster assertions: a solid block, ~1/5 of the page. In colour
    // mode it is split red/blue so a desaturation can be measured.
    if (colorful) {
      page.drawRectangle({
        x: w * 0.1,
        y: h * 0.15,
        width: w * 0.35,
        height: h * 0.5,
        color: rgb(1, 0, 0),
      });
      page.drawRectangle({
        x: w * 0.5,
        y: h * 0.15,
        width: w * 0.35,
        height: h * 0.5,
        color: rgb(0, 0, 1),
      });
    } else {
      page.drawRectangle({ ...inkBlockRect(size), color: rgb(0, 0, 0) });
    }
  }
  return doc.save(unoptimized ? { useObjectStreams: false } : undefined);
}

/**
 * The document `makeStructuredProsePdf` draws on every page, and the Markdown
 * each part must become. `lines` is what is drawn, one visual line each;
 * `text` is the one block it must come out as.
 *
 * Written for the pdf-to-markdown proof. The fixture every other text proof
 * uses draws ONE line per page, so a converter that collapsed each page to a
 * single paragraph passed it: nothing on the page was a second block to lose.
 * Drawn the way generators draw — single line breaks, a larger heading face,
 * vertical gaps between paragraphs, a bullet glyph (U+2022) with a hanging indent — which
 * pdfjs hands back with one EOL per line and NO blank lines at all.
 */
export const STRUCTURED_PROSE = {
  heading: "Findings overview",
  paragraphs: [
    {
      lines: [
        "The first paragraph wraps across two",
        "lines of body text on the page.",
      ],
      text: "The first paragraph wraps across two lines of body text on the page.",
    },
    {
      lines: [
        "A second paragraph follows a gap and has an exam-",
        "ple of a word hyphenated at the break.",
      ],
      text: "A second paragraph follows a gap and has an example of a word hyphenated at the break.",
    },
  ],
  bullets: [
    { lines: ["First bullet item"], text: "First bullet item" },
    {
      lines: ["Second bullet item wraps onto a", "hanging line."],
      text: "Second bullet item wraps onto a hanging line.",
    },
  ],
  closing: "Closing paragraph after the list.",
} as const;

/** A multi-page PDF of `STRUCTURED_PROSE`, one page marker paragraph per page. */
export async function makeStructuredProsePdf(
  label: string,
  { pages = 2 }: { pages?: number } = {},
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const BODY = 11;
  const PITCH = 14; // inside a paragraph
  const GAP = 24; // between blocks: 1.7x the pitch, as a word processor sets it
  for (let i = 0; i < pages; i++) {
    const page = doc.addPage([612, 792]);
    let y = 720;
    const line = (text: string, x = 72, size = BODY, face = font) =>
      page.drawText(text, { x, y, size, font: face });

    line(pageMarker(label, i + 1));
    y -= GAP + 6;
    line(STRUCTURED_PROSE.heading, 72, 16, bold);
    y -= GAP;
    for (const paragraph of STRUCTURED_PROSE.paragraphs) {
      paragraph.lines.forEach((text, j) => {
        if (j > 0) y -= PITCH;
        line(text);
      });
      y -= GAP;
    }
    for (const bullet of STRUCTURED_PROSE.bullets) {
      line("\u2022");
      bullet.lines.forEach((text, j) => {
        if (j > 0) y -= PITCH;
        line(text, 86);
      });
      y -= PITCH;
    }
    y -= GAP - PITCH;
    line(STRUCTURED_PROSE.closing);
  }
  return doc.save();
}

/** One block of Markdown as a reader's renderer would see it. */
export interface MarkdownBlock {
  kind: "heading" | "paragraph" | "item";
  text: string;
}

/**
 * Split Markdown into headings, paragraphs and list items — the structure a
 * renderer shows, read from the downloaded text rather than from the
 * converter's own data.
 */
export function markdownBlocks(markdown: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  for (const chunk of markdown.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
    const lines = chunk.split("\n").filter((l) => l.trim().length > 0);
    if (!lines.length) continue;
    const heading = /^#{1,6}\s+(.*)$/.exec(lines[0] ?? "");
    if (heading && lines.length === 1) {
      blocks.push({ kind: "heading", text: heading[1] ?? "" });
    } else if (lines.every((l) => /^(- |\d+[.)] )/.test(l))) {
      for (const l of lines) {
        blocks.push({ kind: "item", text: l.replace(/^(- |\d+[.)] )/, "") });
      }
    } else {
      blocks.push({ kind: "paragraph", text: lines.join(" ") });
    }
  }
  return blocks;
}

/**
 * Everything wrong with `markdown` as a conversion of a `pages`-page
 * `makeStructuredProsePdf(label)`. Empty means right. A list rather than a
 * boolean so a red proof says WHICH structure was lost.
 */
export function structuredProseProblems(
  markdown: string,
  label: string,
  pages: number,
): string[] {
  const blocks = markdownBlocks(markdown);
  const count = (kind: MarkdownBlock["kind"], text: string) =>
    blocks.filter((b) => b.kind === kind && b.text === text).length;
  const problems: string[] = [];
  const expectEach = (kind: MarkdownBlock["kind"], text: string) => {
    const n = count(kind, text);
    if (n !== pages) {
      problems.push(`expected ${pages} ${kind} block(s) "${text}", found ${n}`);
    }
  };
  for (let n = 1; n <= pages; n++) {
    if (count("paragraph", pageMarker(label, n)) !== 1) {
      problems.push(
        `page marker "${pageMarker(label, n)}" is not its own paragraph`,
      );
    }
  }
  expectEach("heading", STRUCTURED_PROSE.heading);
  for (const p of STRUCTURED_PROSE.paragraphs) expectEach("paragraph", p.text);
  for (const b of STRUCTURED_PROSE.bullets) expectEach("item", b.text);
  expectEach("paragraph", STRUCTURED_PROSE.closing);
  return problems;
}

/**
 * The shape the converter produced before it read geometry: each page one
 * paragraph of everything on it, bullets inline. `structuredProseProblems`
 * must reject it — the positive control for the proof.
 */
export function collapsedStructuredProse(label: string, pages: number): string {
  const sections = [`# ${label.replace(/\.pdf$/i, "")}`];
  for (let n = 1; n <= pages; n++) {
    sections.push(`## Page ${n}`);
    sections.push(
      [
        pageMarker(label, n),
        STRUCTURED_PROSE.heading,
        ...STRUCTURED_PROSE.paragraphs.flatMap((p) => p.lines),
        ...STRUCTURED_PROSE.bullets.flatMap((b) => ["\u2022", ...b.lines]),
        STRUCTURED_PROSE.closing,
      ].join(" "),
    );
  }
  return sections.join("\n\n");
}

/**
 * A PDF carrying a fillable AcroForm: one text field (`e2e.name`, prefilled
 * "Ada Lovelace") and one checked checkbox (`e2e.agree`). The prefill matters:
 * the fill-forms proof writes a DIFFERENT value, so the assertion can tell the
 * filled artifact from the input.
 */
export async function makeFormPdf(label: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([320, 240]);
  page.drawText(pageMarker(label, 1), { x: 20, y: 210, size: 12, font });
  const form = doc.getForm();
  const name = form.createTextField("e2e.name");
  name.setText("Ada Lovelace");
  name.addToPage(page, { x: 24, y: 160, width: 200, height: 20 });
  const agree = form.createCheckBox("e2e.agree");
  agree.check();
  agree.addToPage(page, { x: 24, y: 130, width: 16, height: 16 });
  return doc.save();
}

/**
 * A PDF with one embedded raster image (a generated PNG) and no other content
 * besides the marker — the extract-images input. The image is a red/blue
 * split so a decode of the extracted artifact can check actual pixel content.
 */
export async function makeImageBearingPdf(label: string): Promise<{
  pdf: Uint8Array;
  imageWidth: number;
  imageHeight: number;
}> {
  const width = 96;
  const height = 64;
  const png = encodePng(rgbSplit(width, height), width, height);
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([320, 240]);
  page.drawText(pageMarker(label, 1), { x: 20, y: 210, size: 12, font });
  const image = await embedRasterImage(doc, png, "png");
  await drawRasterImage(page, image, { x: 40, y: 60, width: 192, height: 128 });
  return { pdf: await doc.save(), imageWidth: width, imageHeight: height };
}

/**
 * A PDF with one raster image per page, each embedded as its own format at
 * its native size — the shape an image-to-PDF engine is expected to produce,
 * built here so a proof can hand its assertion a near miss (a dropped file, a
 * re-encoded file, the wrong order) that differs from the real artifact only
 * in the property under test.
 */
export async function makeImagePagesPdf(
  images: readonly { bytes: Uint8Array; format: "jpg" | "png" }[],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const { bytes, format } of images) {
    const image = await embedRasterImage(doc, bytes, format);
    const page = doc.addPage([image.width + 72, image.height + 72]);
    await drawRasterImage(page, image, {
      x: 36,
      y: 36,
      width: image.width,
      height: image.height,
    });
  }
  return doc.save();
}

/**
 * Copy bytes into a Buffer that OWNS its ArrayBuffer.
 *
 * `Buffer.from(string, "base64")` serves small results out of Node's shared
 * 8 KB pool, so the returned view has a non-zero `byteOffset`. pdf-lib 1.17.1's
 * JpegEmbedder then does `new DataView(data.buffer)` — dropping the offset — and
 * reads the pool's first two bytes instead of the image's, failing with
 * "SOI not found in JPEG" on a perfectly valid JPEG.
 *
 * The nasty part is that it depends on SIZE: a ~1 KB blank JPEG is pooled and
 * breaks, while the larger red/blue one is allocated outright and works. So the
 * same helper passed in one case and failed in another, and the error named the
 * image rather than the allocator. `Buffer.alloc` never uses the pool.
 *
 * TASK-75 moved the real fix to the boundary — `embedRasterImage` normalizes
 * the offset for every embed in the repo, so this is no longer load-bearing for
 * the embed. It stays because a fixture that OWNS its bytes is independently
 * worth having: these buffers are written to temp files and handed to a
 * browser, and a view into a shared pool is a footgun in both places.
 */
function detached(bytes: Buffer): Buffer {
  const owned = Buffer.alloc(bytes.length);
  bytes.copy(owned);
  return owned;
}

/** Write bytes to a fresh temp file and return its absolute path. */
export function writeTempFixture(name: string, bytes: Uint8Array): string {
  const dir = mkdtempSync(join(tmpdir(), "pdfxyz-proof-"));
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
}

/* ------------------------------------------------------------------ *
 *  Raster fixtures (PNG in Node, JPEG via the browser's own encoder)
 * ------------------------------------------------------------------ */

/** Left half red, right half blue — unmistakable under any correct decode. */
function rgbSplit(width: number, height: number): Buffer {
  const raw = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 3;
      if (x < width / 2) raw[o] = 0xff;
      else raw[o + 2] = 0xff;
    }
  }
  return raw;
}

/**
 * Minimal PNG encoder (8-bit truecolour, filter 0) — mirrors the reviewable
 * byte-level approach of the worker proof harness rather than importing from
 * it (that file is being edited in parallel and is owned by another task).
 */
export function encodePng(
  rgbData: Buffer,
  width: number,
  height: number,
): Buffer {
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter: none
    rgbData.copy(raw, y * stride + 1, y * width * 3, (y + 1) * width * 3);
  }
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // colour type: truecolour
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

let CRC_TABLE: Int32Array | null = null;
function crc32(buf: Buffer): number {
  if (!CRC_TABLE) {
    CRC_TABLE = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c;
    }
  }
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return c ^ 0xffffffff;
}

/** A generated PNG file on disk: red/blue split at the stated size. */
export function makePngFixture(
  name: string,
  width = 400,
  height = 300,
): { path: string; bytes: Buffer; width: number; height: number } {
  const bytes = encodePng(rgbSplit(width, height), width, height);
  return { path: writeTempFixture(name, bytes), bytes, width, height };
}

/**
 * A PDF of `pages` pages, each covered edge to edge by the supplied JPEG.
 *
 * This is the shape redact-pdf produces, and the shape grayscale-pdf produced
 * until its pages became one-channel DeviceGray images, so it can stand in as
 * their control: hand it a BLANK jpeg and it is "a rasterized output that
 * rendered nothing"; hand it a COLOUR jpeg and it is "a rasterized output that
 * forgot to desaturate"; hand it a NEUTRAL jpeg and it is grayscale-pdf's
 * pre-fix artifact, grey pixels in an RGB container. Each is structurally
 * indistinguishable from a correct artifact, which is the point.
 */
export async function makeRasterizedPdf(
  jpeg: Buffer | Buffer[],
  pages: number,
  size: [number, number],
): Promise<Buffer> {
  // One JPEG for every page, or one per page, which lets a control differ
  // between pages (e.g. a box painted on page 1 only). Either way each page
  // gets its own image XObject (below).
  if (Array.isArray(jpeg) && jpeg.length !== pages) {
    throw new Error(
      `makeRasterizedPdf: ${jpeg.length} images for ${pages} pages`,
    );
  }
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) {
    // One image XObject PER PAGE, as the real tools write them. A single
    // shared image drawn on every page was rejected by the proofs' own
    // "at least one image per page" count before any pixel was looked at —
    // so every control built here failed, but on structure, and the pixel
    // and colour assertions it existed to falsify were never reached.
    const image = await embedRasterImage(
      doc,
      Array.isArray(jpeg) ? jpeg[i]! : jpeg,
      "jpg",
    );
    const page = doc.addPage(size);
    await drawRasterImage(page, image, {
      x: 0,
      y: 0,
      width: size[0],
      height: size[1],
    });
  }
  return Buffer.from(await doc.save());
}

/**
 * A JPEG "render" of a `size`-point page at `scale` px/pt: white, with each
 * given point-space rectangle (bottom-left origin) filled in its colour.
 *
 * Built for controls that must differ from a real output in ONE region only —
 * "the fixture rendered, but the box was never painted" — which a blank page
 * or a colour swatch cannot express.
 */
export async function makeRasterPageInPage(
  page: Page,
  size: [number, number],
  scale: number,
  fills: { rect: PointRect; color: string }[],
): Promise<Buffer> {
  const dataUrl = await page.evaluate(
    ([pageSize, s, list]) => {
      const [w, h] = pageSize as [number, number];
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(w * (s as number));
      canvas.height = Math.round(h * (s as number));
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("2d context unavailable");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      for (const { rect, color } of list as {
        rect: { x: number; y: number; width: number; height: number };
        color: string;
      }[]) {
        const k = s as number;
        ctx.fillStyle = color;
        ctx.fillRect(
          rect.x * k,
          (h - rect.y - rect.height) * k,
          rect.width * k,
          rect.height * k,
        );
      }
      return canvas.toDataURL("image/jpeg", 0.92);
    },
    [size, scale, fills] as const,
  );
  const base64 = dataUrl.split(",")[1];
  if (!base64) throw new Error("canvas.toDataURL returned no payload");
  const bytes = detached(Buffer.from(base64, "base64"));
  assertEncodedAs(bytes, "image/jpeg", dataUrl);
  return bytes;
}

/**
 * A blank white image of exactly the given size, encoded by the browser.
 *
 * This is the positive control for every raster proof: it is well formed, it
 * has the right magic bytes and the right dimensions, and it contains nothing.
 * That is precisely what the pdfjs `wasmUrl` defect shipped — pages that
 * decoded to an empty raster while the tool reported success — so a raster
 * assertion that accepts this is blind to the one defect the raster path has
 * actually had.
 */
export async function makeBlankImageInPage(
  page: Page,
  mime: "image/png" | "image/jpeg",
  width: number,
  height: number,
): Promise<Buffer> {
  const dataUrl = await page.evaluate(
    ([w, h, type]) => {
      const canvas = document.createElement("canvas");
      canvas.width = w as number;
      canvas.height = h as number;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("2d context unavailable");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w as number, h as number);
      return canvas.toDataURL(type as string, 0.92);
    },
    [width, height, mime] as const,
  );
  const base64 = dataUrl.split(",")[1];
  if (!base64) throw new Error("canvas.toDataURL returned no payload");
  const bytes = detached(Buffer.from(base64, "base64"));
  assertEncodedAs(bytes, mime, dataUrl);
  return bytes;
}

/**
 * A browser-encoded JPEG of NEUTRAL ink — black and mid-grey blocks on white.
 *
 * Exactly what grayscale-pdf shipped before it wrote DeviceGray images: pixels
 * with no hue, in the three-component container `canvas.toBlob` always
 * produces. It passes every look-based check (ink present, no saturated
 * colour), so it is the control that isolates the colour-space assertion.
 */
export async function makeNeutralInkJpegInPage(
  page: Page,
  width: number,
  height: number,
): Promise<Buffer> {
  const dataUrl = await page.evaluate(
    ([w, h]) => {
      const canvas = document.createElement("canvas");
      canvas.width = w as number;
      canvas.height = h as number;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("2d context unavailable");
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, w as number, h as number);
      ctx.fillStyle = "#000000";
      ctx.fillRect(0, 0, (w as number) / 2, (h as number) / 2);
      ctx.fillStyle = "#808080";
      ctx.fillRect(
        (w as number) / 2,
        (h as number) / 2,
        w as number,
        h as number,
      );
      return canvas.toDataURL("image/jpeg", 0.92);
    },
    [width, height],
  );
  const base64 = dataUrl.split(",")[1];
  if (!base64) throw new Error("canvas.toDataURL returned no payload");
  const bytes = detached(Buffer.from(base64, "base64"));
  assertEncodedAs(bytes, "image/jpeg", dataUrl);
  return bytes;
}

/**
 * A fixture that is not the format it claims is a silent hole: it makes the
 * control it feeds unrepresentative, and the failure surfaces far away as a
 * parse error inside pdf-lib. Check it where it is made, and say what arrived.
 */
function assertEncodedAs(
  bytes: Buffer,
  mime: "image/png" | "image/jpeg",
  dataUrl: string,
): void {
  const ok =
    mime === "image/jpeg"
      ? bytes[0] === 0xff && bytes[1] === 0xd8
      : bytes
          .subarray(0, 8)
          .equals(
            Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          );
  if (!ok) {
    throw new Error(
      `the browser was asked for ${mime} but returned ${dataUrl.slice(0, 32)}… ` +
        `(first bytes ${[...bytes.subarray(0, 4)].map((b) => b.toString(16)).join(" ")})`,
    );
  }
}

/**
 * A generated JPEG, encoded by the browser under test via a canvas — no JPEG
 * encoder dependency in Node, and the bytes are still synthesized per run.
 * Runs inside the already-loaded tool page, so the CSP in force is the
 * production one.
 */
export async function makeJpegFixtureInPage(
  page: Page,
  name: string,
  width = 400,
  height = 300,
): Promise<{ path: string; bytes: Buffer; width: number; height: number }> {
  const dataUrl = await page.evaluate(
    ([w, h]) => {
      const canvas = document.createElement("canvas");
      canvas.width = w as number;
      canvas.height = h as number;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("2d context unavailable");
      ctx.fillStyle = "#ff0000";
      ctx.fillRect(0, 0, (w as number) / 2, h as number);
      ctx.fillStyle = "#0000ff";
      ctx.fillRect((w as number) / 2, 0, (w as number) / 2, h as number);
      return canvas.toDataURL("image/jpeg", 0.92);
    },
    [width, height],
  );
  const base64 = dataUrl.split(",")[1];
  if (!base64) throw new Error("canvas.toDataURL returned no payload");
  const bytes = detached(Buffer.from(base64, "base64"));
  assertEncodedAs(bytes, "image/jpeg", dataUrl);
  return { path: writeTempFixture(name, bytes), bytes, width, height };
}
