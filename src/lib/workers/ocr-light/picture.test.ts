// @vitest-environment node
// @native-canvas
/**
 * A JPG or PNG sent on its own, in uneven light: Tesseract reads a copy in
 * even light, and the PDF still holds the picture that was sent.
 *
 * The job runs as the daemon runs it, on real files. Tesseract is played: it
 * writes a page of words in the shape of the picture it is given, and no
 * picture when it is told `textonly_pdf`. Python is the real one where it has
 * Pillow; the cases where the step goes wrong are played, so they run on any
 * host. The real Tesseract meets it in `pnpm worker:ocr-light-proof`.
 */
import { execFile } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import {
  PDFDocument,
  PDFName,
  StandardFonts,
  TextRenderingMode,
  setTextRenderingMode,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import { drawRasterImage, embedRasterImage } from "@/lib/pdf/raster-image";
import { renderPdfPages } from "@/tests/pdf-render";
import { pythonWithPillow } from "@/tests/ocr-light/run-checks";
import { runThroughExecutorOrder } from "../capability-chain";
import {
  EVEN_LIGHT_PLUGIN,
  nativeOcrDeps,
  type NativeOcrSeams,
} from "../ocr-native";
import { loadNodeCanvas } from "../pdf-office-export/pdfjs-node";
import { pngChunk } from "../pdf-office-export/png-encode";
import { isolatedOcrSeams } from "../isolate/deps";
import { createProcessorRegistry } from "../processor";
import {
  LIGHT_PROBE_HEIGHT as H,
  LIGHT_PROBE_WIDTH as W,
  lightProbePixels,
  lightProbePng,
  type LightProbeKind,
} from "./light-probe";
import { needsPlain, onPagePicture, readPagePicture } from "./picture";

const python = pythonWithPillow();
type Exec = NonNullable<NativeOcrSeams["exec"]>;

/** A colour photo of the page, so a gray copy in its place is seen. */
async function jpeg(kind: LightProbeKind = "shadow", blue = 0.7) {
  const canvas = loadNodeCanvas().createCanvas(W, H) as unknown as {
    getContext(kind: "2d"): {
      createImageData(w: number, h: number): { data: Uint8ClampedArray };
      putImageData(data: unknown, x: number, y: number): void;
    };
    encode(format: "jpeg", quality: number): Promise<Uint8Array>;
  };
  const context = canvas.getContext("2d");
  const image = context.createImageData(W, H);
  lightProbePixels(kind).forEach((v, i) =>
    image.data.set([v, v, v * blue, 255], i * 4),
  );
  context.putImageData(image, 0, 0);
  return new Uint8Array(await canvas.encode("jpeg", 90));
}

/** The words as Tesseract writes them: hidden, on a page of the shape given. */
async function wordsPage(width: number, height: number, text: string) {
  const doc = await PDFDocument.create();
  doc.setProducer("Tesseract 5.3.0");
  const page = doc.addPage([width, height]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.pushOperators(setTextRenderingMode(TextRenderingMode.Invisible));
  page.drawText(text, { x: 5, y: 5, size: 8, font });
  return doc.save({ useObjectStreams: false });
}

const tsv = (confidence: number) =>
  `level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext\n5\t1\t1\t1\t1\t1\t0\t0\t9\t9\t${confidence}\tword\n`;

const NOTHING = new Uint8Array(0);

interface Run {
  command: string;
  args: string[];
  timeout: number;
  /** The bytes of the picture it was given. */
  given: Uint8Array;
}
type Step = (args: string[]) => unknown;

/** Tesseract played, and Python real or played. */
function engines({
  step,
  tesseract = () => null,
}: {
  step?: Step;
  /** A failure, or what its three files hold in place of the good ones. */
  tesseract?: (
    args: string[],
  ) => Error | { pdf?: Uint8Array; txt?: string; tsv?: string } | null;
} = {}) {
  const runs: Run[] = [];
  const exec: Exec = async (command, args, { timeout, signal }) => {
    const file = command === "python3" ? args[2]! : args[0]!;
    // Counted first: a run on a file that is not there is a run too.
    const run: Run = { command, args: [...args], timeout, given: NOTHING };
    runs.push(run);
    run.given = new Uint8Array(readFileSync(file));
    if (command === "python3") {
      if (step) return step([...args]);
      return promisify(execFile)(python!, [...args], {
        timeout: 60_000,
        windowsHide: true,
        ...(signal ? { signal } : {}),
      });
    }
    const said = tesseract([...args]);
    if (said instanceof Error) throw said;
    const read = readPagePicture(runs.at(-1)!.given)!;
    const [base, onlyText] = [args[1]!, args.includes("textonly_pdf=1")];
    const words = onlyText ? "read in even light" : "read as it came";
    const k = 72 / (read.dpi || 70);
    const page = await wordsPage(read.width * k, read.height * k, words);
    if (args.includes("pdf")) writeFileSync(`${base}.pdf`, said?.pdf ?? page);
    if (args.includes("txt")) writeFileSync(`${base}.txt`, said?.txt ?? words);
    writeFileSync(
      `${base}.tsv`,
      said?.tsv ?? tsv(onlyText || !args.includes("pdf") ? 91 : 40),
    );
  };
  return { exec, runs };
}

const deps = (engine: ReturnType<typeof engines>, seams: NativeOcrSeams = {}) =>
  nativeOcrDeps(
    { PDFXYZ_OCR: "on" },
    {
      exec: engine.exec,
      resolveOnPath: (bin) => bin === "tesseract" || bin === "python3",
      ...seams,
    },
  );

async function job(
  bytes: Uint8Array,
  engine: ReturnType<typeof engines>,
  {
    outputMode = "both",
    seams = {},
  }: {
    outputMode?: string;
    seams?: NativeOcrSeams;
  } = {},
) {
  const png = bytes[0] === 0x89;
  return runThroughExecutorOrder({
    tool: "ocr-pdf",
    input: {
      bytes,
      filename: png ? "photo.png" : "photo.jpg",
      contentType: png ? "image/png" : "image/jpeg",
    },
    options: { languages: ["eng"], outputMode },
    registry: createProcessorRegistry({
      ocr: {
        ...deps(engine, seams),
        installedLanguages: ["eng"],
      },
    }),
    env: { PDFXYZ_OCR: "on" },
  });
}

const delivered = (run: Awaited<ReturnType<typeof job>>) => {
  if (run.stage !== "delivered") throw new Error(`not delivered: ${run.stage}`);
  return {
    files: run.result.artifacts.map((a) => a.bytes),
    text: new TextDecoder().decode(run.result.artifacts.at(-1)!.bytes),
    meta: run.result.results!.ocr!,
  };
};

/** The picture alone on a page, made by pdf-lib's own embedders. */
async function reference(bytes: Uint8Array, width: number, height: number) {
  const doc = await PDFDocument.create();
  const image = await embedRasterImage(
    doc,
    bytes,
    bytes[0] === 0x89 ? "png" : "jpg",
  );
  await drawRasterImage(doc.addPage([width, height]), image, {
    x: 0,
    y: 0,
    width,
    height,
  });
  return doc.save();
}

/** The most any channel of any pixel differs between two one-page PDFs. */
async function apart(one: Uint8Array, other: Uint8Array) {
  const [a, b] = await Promise.all(
    [one, other].map(async (pdf) => (await renderPdfPages(pdf, W))[0]!),
  );
  expect([a!.width, a!.height]).toEqual([b!.width, b!.height]);
  let most = 0;
  for (let i = 0; i < a!.data.length; i++)
    most = Math.max(most, Math.abs(a!.data[i]! - b!.data[i]!));
  return most;
}

/** The same grey picture as a PNG of 16 shades, by a palette of 4 bits. */
async function palettePng() {
  const { deflateSync } = await import("node:zlib");
  const gray = lightProbePixels();
  const row = W / 2 + 1;
  const raw = Buffer.alloc(row * H);
  gray.forEach((v, i) => {
    const [x, y] = [i % W, Math.floor(i / W)];
    raw[y * row + 1 + (x >> 1)]! |= (v >> 4) << (x & 1 ? 0 : 4);
  });
  const head = Buffer.from(lightProbePng("shadow", { dpi: 0 }).subarray(0, 33));
  const ihdr = Buffer.from(head.subarray(16, 29));
  ihdr[8] = 4;
  ihdr[9] = 3;
  return new Uint8Array(
    Buffer.concat([
      head.subarray(0, 8),
      pngChunk("IHDR", ihdr),
      pngChunk(
        "PLTE",
        Uint8Array.from({ length: 48 }, (_, i) =>
          i % 3 === 2 ? (i / 3) * 10 : Math.floor(i / 3) * 17,
        ),
      ),
      pngChunk("IDAT", deflateSync(raw)),
      pngChunk("IEND", new Uint8Array(0)),
    ]),
  );
}

const PICTURES: [string, () => Promise<Uint8Array>, number][] = [
  ["a colour JPG", () => jpeg(), 1],
  ["a PNG", async () => lightProbePng(), 0],
  [
    "a PNG that says no dpi",
    async () => lightProbePng("shadow", { dpi: 0 }),
    0,
  ],
  [
    "a see-through PNG",
    async () => lightProbePng("shadow", { clear: true }),
    0,
  ],
  ["a PNG with a palette", palettePng, 0],
];

describe.skipIf(python === null)("a picture in uneven light", () => {
  it.each(PICTURES)(
    "%s: the copy is read, and the picture that was sent is on the page",
    async (_name, make, most) => {
      const sent = await make();
      const engine = engines();
      const { files, text, meta } = delivered(await job(sent, engine));

      expect(engine.runs.map((r) => r.command)).toEqual([
        "python3",
        "tesseract",
      ]);
      expect(text).toBe("read in even light");
      // The figures of the reading that was used.
      expect(meta.meanConfidence).toBeCloseTo(0.91);
      expect(meta.pageCount).toBe(1);

      const { width, height } = (await PDFDocument.load(files[0]!))
        .getPage(0)
        .getSize();
      expect(await apart(files[0]!, await reference(sent, width, height)))
        // A JPEG is drawn by the same decoder; allow it its rounding.
        .toBeLessThanOrEqual(most);
      // Control: the copy that was read is another picture.
      const copy = engine.runs[1]!.given;
      expect(
        await apart(files[0]!, await reference(copy, width, height)),
      ).toBeGreaterThan(60);
      // The words are on the page, under Tesseract's own name.
      const doc = await PDFDocument.load(files[0]!, { updateMetadata: false });
      expect(doc.getProducer()).toBe("Tesseract 5.3.0");
      expect(files[0]!.length).toBeLessThan(sent.length * 1.3 + 3000);
    },
    60_000,
  );

  it("a JPG stands in the PDF byte for byte", async () => {
    const engine = engines();
    const { files } = delivered(await job(await jpeg(), engine));
    // What was written for Tesseract: the photo with its page size bounded.
    const photo = Buffer.from(engine.runs[0]!.given);
    expect(photo.length).toBeGreaterThan(10_000);
    expect(Buffer.from(files[0]!).includes(photo)).toBe(true);
  });

  it("in even light, one run on the very bytes that were sent", async () => {
    const sent = lightProbePng("even");
    const engine = engines();
    const { text } = delivered(await job(sent, engine));
    expect(text).toBe("read as it came");
    const [, read, ...more] = engine.runs;
    expect(more).toEqual([]);
    expect(read!.args).not.toContain("textonly_pdf=1");
    expect(Buffer.compare(read!.given, sent)).toBe(0);
  });

  it("text only: the copy is read and no PDF is made", async () => {
    const engine = engines();
    const run = delivered(
      await job(lightProbePng("shadow", { clear: true }), engine, {
        outputMode: "text",
      }),
    );
    expect(run.files).toHaveLength(1);
    expect(engine.runs).toHaveLength(2);
    // No picture is needed, so none is drawn plain.
    expect(engine.runs[0]!.args).toHaveLength(5);
    expect(engine.runs[1]!.args.slice(2)).toEqual(["-l", "eng", "txt", "tsv"]);
  });
});

/** The step played: it writes this copy and says so. */
const evens: Step = (args) => {
  writeFileSync(args[3]!, lightProbePng("even"));
  return { stdout: "evened\n", stderr: "" };
};

describe("whatever goes wrong, the picture is read as it came", () => {
  it("positive control: a played step that works is used", async () => {
    const engine = engines({ step: evens });
    const { text } = delivered(await job(lightProbePng(), engine));
    expect(text).toBe("read in even light");
    const [step, read] = engine.runs;
    expect(step!.args.slice(0, 2)).toEqual(["-I", EVEN_LIGHT_PLUGIN]);
    expect(step!.args[4]).toBe("200");
    expect(path.basename(read!.args[0]!)).toBe("evened.png");
    expect(read!.args.slice(2)).toEqual([
      "-l",
      "eng",
      "-c",
      "textonly_pdf=1",
      "pdf",
      "txt",
      "tsv",
    ]);
  });

  const onCopy = (args: string[]) => args.includes("textonly_pdf=1");
  const fail = () => {
    throw Object.assign(new Error("Command failed"), { code: 1 });
  };
  const cases: [string, Parameters<typeof engines>[0]][] = [
    ["the step fails", { step: fail }],
    ["the step finds even light", { step: () => ({ stdout: "as it came\n" }) }],
    ["the step says nothing", { step: () => undefined }],
    [
      "it says it wrote a copy and did not",
      { step: () => ({ stdout: "evened" }) },
    ],
    [
      "Tesseract fails on the copy",
      { step: evens, tesseract: (a) => (onCopy(a) ? new Error("died") : null) },
    ],
    [
      "Tesseract writes no PDF of the copy",
      {
        step: evens,
        tesseract: (a) => (onCopy(a) ? { pdf: new Uint8Array(0) } : null),
      },
    ],
    [
      "no words are found in the copy",
      { step: evens, tesseract: (a) => (onCopy(a) ? { txt: "" } : null) },
    ],
  ];
  it.each(cases)("%s", async (_name, how) => {
    const sent = lightProbePng();
    const engine = engines(how);
    const { files, text, meta } = delivered(await job(sent, engine));
    expect(text).toBe("read as it came");
    expect(meta.meanConfidence).toBeCloseTo(0.4);
    const last = engine.runs.at(-1)!;
    expect(last.args.slice(2)).toEqual(["-l", "eng", "pdf", "txt", "tsv"]);
    expect(Buffer.compare(last.given, sent)).toBe(0);
    expect(last.timeout).toBeGreaterThan(0);
    // Tesseract's own file, as it wrote it.
    expect(Buffer.from(files[0]!).includes("/Picture")).toBe(false);
  });

  it("a step that hangs leaves most of the job's time to read", async () => {
    const engine = engines({ step: fail });
    delivered(await job(lightProbePng(), engine));
    const [step, read] = engine.runs;
    expect(step!.timeout).toBeGreaterThan(0);
    expect(step!.timeout * 4).toBeLessThanOrEqual(300_000);
    expect(read!.timeout).toBeGreaterThan(step!.timeout * 2);
    expect(read!.timeout).toBeLessThanOrEqual(300_000);
  });

  // Tesseract's text of a page without words is a form feed, not an empty
  // file; asked for a PDF alone it writes no text at all.
  it.each(["both", "searchable-pdf"])(
    "no words are found in the copy, as Tesseract says it: %s",
    async (outputMode) => {
      const noWords = {
        txt: String.fromCharCode(12),
        tsv: tsv(91).replace("\tword\n", "\t \n"),
      };
      const engine = engines({
        step: evens,
        tesseract: (a) => (onCopy(a) ? noWords : null),
      });
      const { files, meta } = delivered(
        await job(lightProbePng(), engine, { outputMode }),
      );
      expect(engine.runs).toHaveLength(3);
      expect(meta.meanConfidence).toBeCloseTo(0.4);
      expect(Buffer.from(files[0]!).includes("/Picture")).toBe(false);
    },
  );

  it("a page of words in another shape is not put on the picture", async () => {
    const wide = await wordsPage(300, 100, "words");
    const engine = engines({
      step: evens,
      tesseract: (a) => (onCopy(a) ? { pdf: wide } : null),
    });
    const { text } = delivered(await job(lightProbePng(), engine));
    expect(text).toBe("read as it came");
  });

  it("the daemon's way: the picture goes under the words in a child", async () => {
    const isolated = isolatedOcrSeams(process.env);
    const { files } = delivered(
      await job(lightProbePng(), engines({ step: evens }), { seams: isolated }),
    );
    const here = delivered(
      await job(lightProbePng(), engines({ step: evens })),
    );
    expect(Buffer.from(files[0]!).includes("/Picture")).toBe(true);
    expect(files[0]!.length).toBe(here.files[0]!.length);
  }, 60_000);

  it("that child stops: the picture is read as it came", async () => {
    const engine = engines({ step: evens });
    const { text } = delivered(
      await job(lightProbePng(), engine, {
        seams: { pictureUnderWords: () => Promise.reject(new Error("died")) },
      }),
    );
    expect(text).toBe("read as it came");
    expect(engine.runs).toHaveLength(3);
  });

  it.each([
    ["no Python", { resolveOnPath: (bin: string) => bin === "tesseract" }],
    ["the step is turned off", { evenLight: null }],
    ["the step's file is missing", { evenLight: "/not/here.py" }],
  ] as const)("%s: one run, as before", async (_name, seams) => {
    const engine = engines({ step: evens });
    const { text } = delivered(await job(lightProbePng(), engine, { seams }));
    expect(text).toBe("read as it came");
    expect(engine.runs.map((r) => r.command)).toEqual(["tesseract"]);
  });

  it("an attempt that is over does not go on to Tesseract", async () => {
    const over = new AbortController();
    const engine = engines({
      step: (args) => {
        over.abort();
        return evens(args);
      },
    });
    await expect(
      deps(engine).runner!({
        options: {
          languages: ["eng"],
          outputMode: "both",
          redoOcr: false,
          deskew: false,
          rotatePages: false,
        },
        inputs: [
          {
            fileId: "f_1234567890",
            filename: "photo.png",
            contentType: "image/png",
            bytes: lightProbePng(),
          },
        ],
        signal: over.signal,
      }),
    ).rejects.toThrow();
    expect(engine.runs.map((r) => r.command)).toEqual(["python3"]);
  });
});

describe("what is read of a picture file", () => {
  /** A JPEG of only a frame header, with this many components and bits. */
  const frame = (parts: number, bits = 8) =>
    Uint8Array.of(
      0xff,
      0xd8,
      0xff,
      0xc0,
      0,
      17,
      bits,
      0,
      40,
      0,
      30,
      parts,
      ...new Array<number>(9).fill(0),
      0xff,
      0xd9,
    );
  it("its size and dpi, and nothing of a kind this does not do", () => {
    expect(readPagePicture(lightProbePng())).toMatchObject({
      width: W,
      height: H,
      dpi: 200,
    });
    expect(readPagePicture(lightProbePng("even", { dpi: 0 }))!.dpi).toBe(0);
    expect(readPagePicture(frame(3))).toMatchObject({ width: 30, height: 40 });
    for (const bytes of [frame(4), frame(3, 12), new Uint8Array([1, 2, 3])])
      expect(readPagePicture(bytes)).toBeNull();
    // Cut anywhere, it is an answer and not an error.
    for (const whole of [lightProbePng(), frame(3)])
      for (let n = 0; n < Math.min(whole.length, 120); n++)
        expect(() => readPagePicture(whole.subarray(0, n))).not.toThrow();
  });

  it("an interlaced or see-through PNG is drawn plain first", () => {
    const woven = new Uint8Array(lightProbePng());
    woven[28] = 1;
    expect(needsPlain(readPagePicture(woven)!)).toBe(true);
    expect(
      needsPlain(readPagePicture(lightProbePng("even", { clear: true }))!),
    ).toBe(true);
    expect(needsPlain(readPagePicture(lightProbePng())!)).toBe(false);
  });

  it("the picture is drawn before the words, over the whole page", async () => {
    const out = await PDFDocument.load(
      await onPagePicture(
        await wordsPage(W / 2, H / 2, "words"),
        readPagePicture(lightProbePng())!,
      ),
    );
    const contents = out.getPage(0).node.Contents();
    const first = out.context.lookup(
      (contents as unknown as { get(i: number): never }).get(0),
    ) as unknown as { getContentsString?: () => string; contents: Uint8Array };
    expect(Buffer.from(first.contents).toString()).toMatch(
      new RegExp(`^q ${W / 2} 0 0 ${H / 2} 0 0 cm /\\S+ Do Q`),
    );
    expect(out.getPage(0).node.Resources()!.has(PDFName.of("Font"))).toBe(true);
  });

  // The worker image, 2026-12-27: Tesseract's page of a JPG of 1104 by 640
  // pixels at 95 dpi is 836.72 wide and draws the picture 836.716 wide. Ours
  // was drawn 836.72 wide, and one pixel in eight came out another shade.
  it.each([
    ["at Tesseract's own dots an inch", 836.72, 485.05, "836.716 0 0 485.053"],
    ["without a stated dpi", 1135.54, 658.29, "1135.54 0 0 658.286"],
    ["on a page of no whole dpi", 830, 481.16, "830 0 0 481.16"],
  ])("the picture is as large as Tesseract draws it, %s", async (...given) => {
    const [, width, height, drawn] = given;
    const out = await onPagePicture(await wordsPage(width, height, "words"), {
      ...readPagePicture(lightProbePng())!,
      width: 1104,
      height: 640,
    });
    expect(Buffer.from(out).toString("latin1")).toContain(
      `q ${drawn} 0 0 cm /Picture`,
    );
  });
});
