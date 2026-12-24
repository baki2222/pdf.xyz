// @vitest-environment node
// @native-canvas
import { readFile, readdir } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { nodeAssetOptions } from "@/tests/pdf-image-decode";
import {
  CHINESE,
  JAPANESE,
  cjkPdf,
  commentPdf,
  heavyPagePdf,
  pictureAndTextPdf,
  sharedPicturePdf,
} from "@/tests/pdf-part-fixtures";
import { PdfPartMissingError } from "./part-missing";
import { detectFormFields, type DetectOptions } from "./form-detect-read";
import {
  PART_GRACE_MS,
  PART_WAIT_MS,
  SECOND_WAIT_MS,
  isPart,
  withPartCheck,
} from "./pdfjs-parts";
import { readForReflow } from "./reflow-read";
import { extractPdfText } from "./text";
import { PDFJS_DOCUMENT_DEFAULTS } from "./wasm-assets";

/**
 * The missing-part check on the SHIPPED pdf.js: `fetch` answers from the
 * installed package, except for what a test blocks. Each control shows pdf.js
 * by itself, so that a pdf.js that one day reports the part is noticed.
 */
let blocked: RegExp | null = null;
/** Asked for, and no answer ever comes. */
let hangs: RegExp | null = null;
let answer: (init?: RequestInit) => Response | Promise<Response> = () =>
  new Response("", { status: 503 });
const realFetch = globalThis.fetch;
let asked: string[] = [];
/** Unanswered requests that were ended. */
let ended: string[] = [];
/** How each was asked for: "reload" goes past the browser's HTTP cache. */
let how: (string | undefined)[] = [];

const load = () =>
  import("pdfjs-dist/legacy/build/pdf.mjs") as unknown as Promise<
    typeof import("pdfjs-dist")
  >;
type Pdfjs = Awaited<ReturnType<typeof load>>;
type Opened = Awaited<ReturnType<Pdfjs["getDocument"]>["promise"]>;
/** One for the page, as `loadPdfjs` keeps it: the documents share a worker. */
let checked: Pdfjs | undefined;
let toClose: { destroy(): Promise<void> }[] = [];

/**
 * An address only `fetch` knows. The worker imports a decoder's script version
 * by itself, and from the package's folder that would always work here.
 */
const FAR = { wasmUrl: "https://parts.test/wasm/" };

beforeEach(() => {
  blocked = null;
  asked = [];
  how = [];
  ended = [];
  answer = () => new Response("", { status: 503 });
  hangs = null;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    how.push(init?.cache);
    asked.push(url.slice(url.lastIndexOf("/") + 1));
    if (hangs?.test(url))
      return new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => {
          ended.push(url.slice(url.lastIndexOf("/") + 1));
          reject(init.signal!.reason);
        });
      });
    if (blocked?.test(url)) return answer(init);
    const file = url.replace(FAR.wasmUrl, nodeAssetOptions().wasmUrl);
    return new Response(await readFile(fileURLToPath(file)));
  });
});

afterEach(async () => {
  blocked = null;
  await Promise.all(toClose.map((task) => task.destroy()));
  toClose = [];
  vi.unstubAllGlobals();
});

async function open(
  bytes: Uint8Array,
  extra: object = {},
  pdfjs?: Pdfjs,
): Promise<Opened> {
  const task = (pdfjs ?? (checked ??= withPartCheck(await load()))).getDocument(
    {
      data: bytes.slice(),
      disableFontFace: true,
      ...PDFJS_DOCUMENT_DEFAULTS,
      ...nodeAssetOptions(),
      ...extra,
    },
  );
  toClose.push(task);
  return task.promise;
}

const textOf = async (doc: Opened, page = 1) =>
  (await (await doc.getPage(page)).getTextContent()).items
    .map((item) => ("str" in item ? item.str : ""))
    .join("");

/** Dark pixels of a page: 0 is a page with a hole where its picture is. */
async function ink(
  doc: Opened,
  number = 1,
  onTask?: (
    task: ReturnType<Awaited<ReturnType<Opened["getPage"]>>["render"]>,
  ) => void,
): Promise<number> {
  const page = await doc.getPage(number);
  const viewport = page.getViewport({ scale: 1 });
  const { canvas, context } = (
    doc as unknown as {
      canvasFactory: {
        create(
          width: number,
          height: number,
        ): { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D };
      };
    }
  ).canvasFactory.create(viewport.width, viewport.height);
  const task = page.render({ canvas: null, canvasContext: context, viewport });
  onTask?.(task);
  await task.promise;
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
  let dark = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i]! < 128) dark += 1;
  return dark;
}

/** What a hotel's or an office's network answers with, status 200. */
const signIn = (type: string) =>
  new Response("<!doctype html><p>Sign in", {
    headers: { "content-type": type },
  });

describe("a character map that did not arrive", () => {
  it("control: pdf.js by itself reads the page as empty and says nothing", async () => {
    // Its own Node factory reads files, so the address is made wrong instead.
    const doc = await open(
      await cjkPdf(),
      { cMapUrl: "file:///nowhere/" },
      await load(),
    );
    expect(await textOf(doc)).toBe("");
  });

  it("refuses the read, and reads it whole on the next try", async () => {
    const doc = await open(await cjkPdf(["chinese", "japanese"]));
    blocked = /UniGB/;
    await expect(textOf(doc)).rejects.toThrow(PdfPartMissingError);
    // The other page needs another map, so it is whole.
    expect(await textOf(doc, 2)).toBe(JAPANESE);
    blocked = null;
    expect(await textOf(doc)).toBe(CHINESE);
    // Once, and again by each later operation. The page that needed another
    // map did not make the first one's document fail.
    const maps = how.filter((_, i) => asked[i]!.startsWith("UniGB"));
    expect(maps).toEqual(["default", "reload", "reload"]);
  });

  it("refuses the drawing too, and draws it on the next try", async () => {
    const doc = await open(await cjkPdf());
    blocked = /bcmap/;
    await expect(ink(doc)).rejects.toThrow(PdfPartMissingError);
    blocked = null;
    await expect(ink(doc)).resolves.toBeGreaterThanOrEqual(0);
    expect(await textOf(doc)).toBe(CHINESE);
  });

  for (const type of ["text/html", "text/plain", "application/octet-stream"])
    it(`a sign-in page in its place is not the map, sent as ${type}`, async () => {
      const doc = await open(await cjkPdf());
      blocked = /bcmap/;
      answer = () => signIn(type);
      await expect(textOf(doc)).rejects.toThrow(PdfPartMissingError);
    });

  it("a comment's map is a part too: its page's annotations are refused, then read", async () => {
    const doc = await open(await commentPdf());
    const page = await doc.getPage(1);
    blocked = /bcmap/;
    // The page's own text needs no map.
    expect(await textOf(doc)).toContain("Harbour notes");
    await expect(page.getAnnotations()).rejects.toThrow(PdfPartMissingError);
    blocked = null;
    expect(await page.getAnnotations()).toHaveLength(1);
  });

  it("the document closes while its request is still held", async () => {
    const doc = await open(await cjkPdf());
    blocked = /bcmap/;
    await expect(textOf(doc)).rejects.toThrow(PdfPartMissingError);
    await toClose.pop()!.destroy();
  });

  it("the document closes at once while its request is still on its way", async () => {
    const doc = await open(await cjkPdf());
    hangs = /bcmap/;
    const read = textOf(doc).catch(() => "refused");
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    // Without letting go of it pdf.js waits for the map, here for ever.
    await toClose.pop()!.destroy();
    await read;
  });
});

describe("a part that is never answered", () => {
  /** The timers of `PART_WAIT_MS`, run by the test and not by the clock. */
  const heldWaits = (wait = PART_WAIT_MS) => {
    const { setTimeout: set, clearTimeout: clear } = globalThis;
    const live = new Map<unknown, () => void>();
    let armed = 0;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((
      run: () => void,
      after?: number,
      ...rest: []
    ) => {
      const timer = set(run, after, ...rest);
      if (after !== wait) return timer;
      armed += 1;
      live.set(timer, run);
      return timer;
    }) as typeof setTimeout);
    vi.spyOn(globalThis, "clearTimeout").mockImplementation((timer) => {
      live.delete(timer);
      clear(timer);
    });
    return {
      armed: () => armed,
      live: () => live.size,
      runOut: () => [...live.values()].forEach((run) => run()),
    };
  };
  afterEach(() => void vi.restoreAllMocks());

  it("counts as failed after its time, so the read is refused", async () => {
    const waits = heldWaits();
    const doc = await open(await cjkPdf());
    hangs = /bcmap/;
    const read = textOf(doc);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(waits.live()).toBe(1);
    waits.runOut();
    await expect(read).rejects.toThrow(PdfPartMissingError);
    vi.restoreAllMocks();
    hangs = null;
    expect(await textOf(doc)).toBe(CHINESE);
  });

  it("a decoder that is not answered leaves its script version a short wait", async () => {
    const waits = heldWaits();
    hangs = /jbig2/;
    const drawing = ink(await open(await sharedPicturePdf("jbig2", 1), FAR));
    const refused = expect(drawing).rejects.toThrow(PdfPartMissingError);
    await vi.waitFor(() => expect(asked).toEqual(["jbig2.wasm"]));
    vi.restoreAllMocks();
    const second = heldWaits(SECOND_WAIT_MS);
    waits.runOut();
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]).toBe("jbig2_nowasm_fallback.js");
    expect(second.live()).toBe(1);
    second.runOut();
    await refused;
    expect(PART_WAIT_MS + SECOND_WAIT_MS).toBeLessThan(40_000);
  });

  it("documents that wait for one part share its request, ended with the last", async () => {
    hangs = /bcmap/;
    const bytes = await cjkPdf();
    const reads = [];
    for (let i = 0; i < 2; i += 1)
      reads.push(textOf(await open(bytes)).catch(() => "ended"));
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    // A page that needs no map: by its end the second read has asked too.
    await textOf(await open(await commentPdf()));
    expect(asked).toHaveLength(1);
    await toClose.shift()!.destroy();
    expect(ended).toEqual([]);
    await toClose.shift()!.destroy();
    expect(ended).toHaveLength(1);
    await Promise.all(reads);
    // The next try is a request of its own, and an ordinary one.
    hangs = null;
    expect(await textOf(await open(bytes))).toBe(CHINESE);
    expect(how[1]).toBe("default");
  });

  /** The map from a real server that sends its next piece when told to. */
  const PIECES = 6;
  const pieceByPiece = async () => {
    const map = await readFile(
      fileURLToPath(nodeAssetOptions().cMapUrl + "UniGB-UCS2-H.bcmap"),
    );
    const size = Math.ceil(map.length / PIECES);
    const closed = vi.fn();
    let to: ServerResponse | undefined;
    let sent = 0;
    const server = createServer((_, response) => {
      to = response.on("close", closed);
      response.flushHeaders();
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    onTestFinished(() => {
      server.closeAllConnections();
      server.close();
    });
    const { port } = server.address() as AddressInfo;
    answer = (init) => realFetch(`http://127.0.0.1:${port}/`, init);
    blocked = /UniGB-UCS2-H/;
    return {
      closed,
      send() {
        to!.write(map.subarray(sent * size, ++sent * size));
        if (sent === PIECES) to!.end();
      },
    };
  };

  it("a slow part is waited for as long as it goes on coming", async () => {
    const waits = heldWaits();
    const server = await pieceByPiece();
    const read = textOf(await open(await cjkPdf()));
    // Asked, and answered: the wait starts again at each.
    await vi.waitFor(() => expect(waits.armed()).toBe(2));
    for (let piece = 1; piece < PIECES; piece += 1) {
      server.send();
      await vi.waitFor(() => expect(waits.armed()).toBe(2 + piece));
      // The earlier wait is over, so it cannot end the request any more.
      expect(waits.live()).toBe(1);
    }
    // The last one, after which pdf.js asks for the next map.
    server.send();
    expect(await read).toBe(CHINESE);
    expect(waits.live()).toBe(0);
  });

  it("a part that stops half way is given up, and its request ended", async () => {
    const waits = heldWaits();
    const server = await pieceByPiece();
    const read = textOf(await open(await cjkPdf()));
    await vi.waitFor(() => expect(waits.armed()).toBe(2));
    server.send();
    await vi.waitFor(() => expect(waits.armed()).toBe(3));
    waits.runOut();
    await expect(read).rejects.toThrow(PdfPartMissingError);
    await vi.waitFor(() => expect(server.closed).toHaveBeenCalled());
  });

  /** The shipped readers, on this pdf.js. */
  const loadReader = async () => {
    const pdfjs = (checked ??= withPartCheck(await load()));
    return {
      ...pdfjs,
      getDocument: (src: object) =>
        pdfjs.getDocument({
          ...src,
          disableFontFace: true,
          ...nodeAssetOptions(),
          ...FAR,
        }),
    } as unknown as Pdfjs;
  };

  it.each([
    [
      "text",
      (bytes: Uint8Array, signal: AbortSignal) =>
        extractPdfText(bytes, loadReader, { signal }),
    ],
    [
      "PDF to HTML",
      (bytes: Uint8Array, signal: AbortSignal) =>
        readForReflow(bytes, reflow(signal), loadReader),
    ],
    [
      "Find fields",
      (bytes: Uint8Array, signal: AbortSignal) =>
        detectFormFields(bytes, {
          signal,
          loadReader: loadReader as DetectOptions["loadReader"],
        }),
    ],
  ])("Cancel ends the wait: %s", async (_, read) => {
    hangs = /bcmap/;
    const cancel = new AbortController();
    const work = read(await cjkPdf(), cancel.signal);
    const outcome = work.catch((err: Error) => err.name);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    cancel.abort();
    expect(await outcome).toBe("AbortError");
    // Left open, the browser would hold the next try behind it.
    await vi.waitFor(() => expect(ended).toHaveLength(1));
  });

  const reflow = (signal?: AbortSignal) => ({
    pictures: false,
    removeRepeated: false,
    signal,
  });

  it("text over a stencil is read whole with no decoder", async () => {
    blocked = /jbig2/;
    const bytes = await pictureAndTextPdf("stencil");
    const { text } = await readForReflow(bytes, reflow(), loadReader);
    expect(text.text.match(/Harbour notes/g)).toHaveLength(2);
    // The heading's and the label's fonts were told apart.
    expect(Object.keys(text.pages[0]!.fontStyles ?? {})).toHaveLength(2);
    expect(asked).toEqual([]);

    const found = await detectFormFields(bytes, {
      loadReader: loadReader as DetectOptions["loadReader"],
    });
    expect(found.pages.map(({ outcome }) => outcome)).toEqual([
      "found",
      "found",
    ]);
    // It asked for the decoder first: with it, the pictures count too.
    expect(asked).toContain("jbig2.wasm");
  });

  it("a stencil alone may be a scan, so Find fields is still refused", async () => {
    blocked = /jbig2/;
    await expect(
      detectFormFields(await sharedPicturePdf("stencil", 1), {
        loadReader: loadReader as DetectOptions["loadReader"],
      }),
    ).rejects.toThrow(PdfPartMissingError);
  });
});

describe("a decoder that did not arrive", () => {
  // First, and on its own: the worker keeps the wasm once it has it.
  it("the script version is enough: nothing is refused", async () => {
    const doc = await open(await sharedPicturePdf("jbig2", 1));
    blocked = /\.wasm/;
    expect(await ink(doc)).toBeGreaterThan(1000);
    expect(asked).toEqual(["jbig2.wasm", "jbig2_nowasm_fallback.js"]);
  });

  for (const codec of ["jbig2", "jpx"] as const) {
    const name = codec === "jbig2" ? /jbig2/ : /openjpeg/;

    it(`${codec}: refuses each page, then draws all of them, one picture shared by the pages`, async () => {
      const doc = await open(await sharedPicturePdf(codec, 3));
      // pdf.js asks for a decoder through the document opened last. This one
      // closes, and the request must still arrive (without it: no end).
      await open(await cjkPdf());
      await toClose.pop()!.destroy();
      blocked = name;
      // A caller that reads the list and no picture is not refused.
      const page = await doc.getPage(1);
      const listed = { listOnly: true } as object;
      expect((await page.getOperatorList(listed)).fnArray).not.toEqual([]);
      await expect(page.getOperatorList()).rejects.toThrow(PdfPartMissingError);
      await expect(ink(doc, 1)).rejects.toThrow(PdfPartMissingError);
      await expect(ink(doc, 2)).rejects.toThrow(PdfPartMissingError);
      blocked = null;
      const drawn = [await ink(doc, 1), await ink(doc, 2), await ink(doc, 3)];
      expect(drawn[0]).toBeGreaterThan(1000);
      expect(drawn).toEqual([drawn[0], drawn[0], drawn[0]]);
    });
  }

  it("a sign-in page is neither the decoder nor its script version", async () => {
    const { wrapped } = await fresh();
    const doc = await open(await sharedPicturePdf("jbig2", 1), FAR, wrapped);
    blocked = /jbig2/;
    answer = () => signIn("text/plain");
    await expect(ink(doc)).rejects.toThrow(PdfPartMissingError);
    expect(asked).toEqual(["jbig2.wasm", "jbig2_nowasm_fallback.js"]);
  });

  /**
   * A pdf.js and a worker of its own, which have no decoder yet, under the
   * check; and every document it really opened.
   */
  let made = 0;
  const fresh = async () => {
    const build = nodeAssetOptions().wasmUrl.replace("/wasm/", "/legacy/build");
    made += 1;
    delete (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker;
    const pdfjs = (await import(
      /* @vite-ignore */ `${build}/pdf.mjs?${made}`
    )) as Pdfjs;
    pdfjs.GlobalWorkerOptions.workerSrc = `${build}/pdf.worker.mjs?${made}`;
    const real: ReturnType<Pdfjs["getDocument"]>[] = [];
    /** What pdf.js was told about each decoder it asked for. */
    const answers: string[] = [];
    type Factory = new (urls: object) => {
      fetch(part: { kind: string }): Promise<Uint8Array>;
    };
    const wrapped = withPartCheck({
      ...pdfjs,
      getDocument: (src: { BinaryDataFactory: Factory }) => {
        class Told extends src.BinaryDataFactory {
          override fetch(part: { kind: string }) {
            const answer = super.fetch(part);
            if (part.kind === "wasmUrl") {
              const at = answers.push("none") - 1;
              answer.then(
                () => (answers[at] = "part"),
                (err: Error) => (answers[at] = err.message),
              );
            }
            return answer;
          }
        }
        const task = pdfjs.getDocument({ ...src, BinaryDataFactory: Told });
        real.push(task);
        return task;
      },
    } as unknown as Pdfjs);
    const left = () => real.filter((task) => !task.destroyed).length;
    return { wrapped, real, left, answers };
  };

  for (const kind of ["jbig2", "stencil", "jpx"] as const) {
    it(`${kind}: another document closing does not answer for the one that still waits`, async () => {
      const { wrapped, left } = await fresh();
      const bytes = await sharedPicturePdf(kind, 2);
      const doc = await open(bytes, FAR, wrapped);
      const other = await open(bytes, FAR, wrapped);
      const close = toClose.pop()!;
      blocked = /jbig2|openjpeg/;
      await expect(ink(other)).rejects.toThrow(PdfPartMissingError);
      const waits = ink(doc).then(
        (dark) => dark,
        (err: unknown) => err,
      );
      // It has drawn, and pdf.js asks through it. It closes at once.
      await close.destroy();
      expect(await waits).toBeInstanceOf(PdfPartMissingError);
      await expect(ink(doc, 2)).rejects.toThrow(PdfPartMissingError);
      blocked = null;
      expect(await ink(doc, 1)).toBeGreaterThan(1000);
      expect(await ink(doc, 2)).toBeGreaterThan(1000);
      // The closed one was kept for the part, and only for that long: what is
      // left is the open document and the stand-in pdf.js asks through.
      await vi.waitFor(() => expect(left()).toBe(2));
      await toClose.pop()!.destroy();
      await vi.waitFor(() => expect(left()).toBe(0));
    });
  }

  it("the document a request went through can close, and so can the next ones", async () => {
    const { wrapped, left } = await fresh();
    const doc = await open(await sharedPicturePdf("jbig2", 1), FAR, wrapped);
    const text = await cjkPdf();
    const visit = async () => {
      await open(text, FAR, wrapped);
      await toClose.pop()!.destroy();
    };
    // The request goes through the document that stands in for this one...
    await visit();
    blocked = /jbig2/;
    await expect(ink(doc)).rejects.toThrow(PdfPartMissingError);
    // ...and these must not take the way back from it.
    await visit();
    await visit();
    blocked = null;
    expect(await ink(doc)).toBeGreaterThan(1000);
    await toClose.pop()!.destroy();
    await vi.waitFor(() => expect(left()).toBe(0));
  });

  it("documents that close at the same moment all close", async () => {
    const { wrapped, left } = await fresh();
    const bytes = await cjkPdf();
    for (let i = 0; i < 3; i++) await open(bytes, FAR, wrapped);
    // The last one first: its stand-in opens while the others close.
    await Promise.all(toClose.reverse().map((task) => task.destroy()));
    await vi.waitFor(() => expect(left()).toBe(0));
  });

  it("closing the last document ends the ones that waited", async () => {
    const { wrapped, real, left } = await fresh();
    const bytes = await sharedPicturePdf("jpx", 1);
    const tasks = [];
    blocked = /openjpeg/;
    for (let i = 0; i < 3; i++) {
      const doc = await open(bytes, FAR, wrapped);
      tasks.push(toClose.at(-1)!);
      await expect(ink(doc)).rejects.toThrow(PdfPartMissingError);
    }
    for (const task of tasks) await task.destroy();
    expect(real.length).toBeGreaterThanOrEqual(3);
    await vi.waitFor(() => expect(left()).toBe(0));
    blocked = null;
    expect(await ink(await open(bytes, FAR, wrapped))).toBeGreaterThan(1000);
  });

  for (const kind of ["jbig2", "stencil", "jpx"] as const)
    it(`${kind}: the last document closes, and pdf.js is not told to use the script version`, async () => {
      const { wrapped, left, answers } = await fresh();
      const bytes = await sharedPicturePdf(kind, 1);
      blocked = /jbig2|openjpeg/;
      await expect(ink(await open(bytes, FAR, wrapped))).rejects.toThrow(
        PdfPartMissingError,
      );
      await toClose.pop()!.destroy();
      await vi.waitFor(() => expect(left()).toBe(0));
      // The next document asks anew, and is told once the script is there.
      blocked = /\.wasm/;
      asked = [];
      const next = await open(bytes, {}, wrapped);
      expect(await ink(next)).toBeGreaterThan(1000);
      expect(asked[0]).toMatch(/wasm$/);
      // The first request had no answer at all. Told to use the script, the
      // worker imports it at once, with the network still down, and keeps
      // that failure: every later picture that needs the script is blank.
      expect(answers).toEqual(["none", "script-version"]);
    });

  it("a decoder that never answers does not keep the last document open", async () => {
    const { wrapped, left } = await fresh();
    const bytes = await sharedPicturePdf("jbig2", 1);
    hangs = /jbig2/;
    const drawing = ink(await open(bytes, FAR, wrapped)).catch(() => "ended");
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await toClose.pop()!.destroy();
    expect(await drawing).toBe("ended");
    expect(ended).toEqual(["jbig2.wasm"]);
    await vi.waitFor(() => expect(left()).toBe(0));
    hangs = null;
    expect(await ink(await open(bytes, FAR, wrapped))).toBeGreaterThan(1000);
  });

  it("a worker that a stencil keeps busy is ended, and only when nobody uses it", async () => {
    const { wrapped } = await fresh();
    const bytes = await sharedPicturePdf("stencil", 1);
    const ended = vi.fn();
    // pdf.js takes only its own class for a worker; the check only ends it.
    const src = { ...FAR, worker: { destroy: ended } };
    const refused = async () => {
      blocked = /jbig2/;
      await expect(ink(await open(bytes, src, wrapped))).rejects.toThrow(
        PdfPartMissingError,
      );
      await toClose.pop()!.destroy();
    };
    await refused();
    // Another document opens within the grace: the worker is kept for it...
    const other = await open(await cjkPdf(), src, wrapped);
    // (a refused read takes the whole grace, so the other one is over)
    blocked = /bcmap/;
    await expect(textOf(other)).rejects.toThrow(PdfPartMissingError);
    expect(ended).not.toHaveBeenCalled();
    blocked = null;
    expect(await textOf(other)).toBe(CHINESE);
    // ...and ended when that one has closed.
    await toClose.pop()!.destroy();
    await vi.waitFor(() => expect(ended).toHaveBeenCalledTimes(1));
    // By itself, after the grace.
    await refused();
    expect(ended).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(ended).toHaveBeenCalledTimes(2), 3000);
  }, 20_000);

  it("a heavy page that needs no decoder is drawn, however long it takes", async () => {
    const doc = await open(
      await heavyPagePdf(60_000),
      FAR,
      (await fresh()).wrapped,
    );
    blocked = /jbig2/;
    await expect(ink(doc, 2)).rejects.toThrow(PdfPartMissingError);
    // A slow phone: each short turn of the drawing comes late.
    let turns = 0;
    const dark = await ink(doc, 1, (task) => {
      task.onContinue = (next: () => void) => {
        turns += 1;
        setTimeout(next, 150);
      };
    });
    expect(dark).toBeGreaterThan(1000);
    // Health: the turns alone took longer than the grace.
    expect(turns * 150).toBeGreaterThan(PART_GRACE_MS * 1.2);
    // The page that waits is still refused.
    await expect(ink(doc, 2)).rejects.toThrow(PdfPartMissingError);
  }, 30_000);

  it("a long list that goes on coming is waited for, and refused once it stops", async () => {
    // Where the shipped pdf.js keeps the list while it comes.
    const real = await (await open(await cjkPdf())).getPage(1);
    await real.getOperatorList();
    const lists = (
      real as unknown as {
        _intentStates: Map<string, { operatorList: { fnArray: number[] } }>;
      }
    )._intentStates;
    const [state] = [...lists.values()];
    expect(state!.operatorList.fnArray.length).toBeGreaterThan(0);

    // A page whose list takes far longer than any here, by hand.
    const operatorList = { fnArray: [] as number[], argsArray: [] };
    const page = {
      _intentStates: new Map([["list", { operatorList }]]),
      render: () => {},
      getOperatorList: () => new Promise(() => {}),
      getTextContent: () => {},
      getAnnotations: () => {},
    };
    let factory!: { fetch(part: object): Promise<unknown> };
    const { getDocument } = withPartCheck({
      OPS: { dependency: 1 },
      getDocument: (src: {
        BinaryDataFactory: new (urls: object) => typeof factory;
      }) => {
        factory = new src.BinaryDataFactory({ wasmUrl: FAR.wasmUrl });
        const doc = { getPage: async () => page, cleanup: async () => {} };
        return { promise: Promise.resolve(doc), destroy: async () => {} };
      },
    } as unknown as Pdfjs);
    const task = getDocument({});
    toClose.push(task);
    const watched = await (await task.promise).getPage(1);
    blocked = /jbig2/;
    let refused: unknown;
    watched.getOperatorList().catch((err: unknown) => (refused = err));
    void factory.fetch({ kind: "wasmUrl", filename: "jbig2.wasm" });
    // Twice the grace, and something new ten times in each.
    await new Promise<void>((listed) => {
      const more = setInterval(() => {
        if (operatorList.fnArray.push(1) < 20) return;
        clearInterval(more);
        listed();
      }, PART_GRACE_MS / 10);
    });
    expect(refused).toBeUndefined();
    // The page is blocked for longer than the grace: that is one look.
    const lock = new Int32Array(new SharedArrayBuffer(4));
    Atomics.wait(lock, 0, 0, PART_GRACE_MS * 1.2);
    for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
    expect(refused).toBeUndefined();
    await vi.waitFor(
      () => expect(refused).toBeInstanceOf(PdfPartMissingError),
      PART_GRACE_MS * 2,
    );
  }, 20_000);

  it("a text page of the same file is still read and drawn", async () => {
    const doc = await open(await cjkPdf());
    blocked = /wasm/;
    expect(await textOf(doc)).toBe(CHINESE);
    await expect(ink(doc)).resolves.toBeGreaterThanOrEqual(0);
  });
});

describe("a font replaced on purpose", () => {
  it("Symbol with no font address is drawn by the computer, not refused", async () => {
    const { PDFDocument, StandardFonts } = await import("pdf-lib");
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([200, 150]);
    const font = await pdf.embedFont(StandardFonts.ZapfDingbats);
    page.drawText("✓", { font, x: 50, y: 50, size: 60 });
    // Not every computer has a tick to draw: the page's line is what shows
    // that the page was drawn.
    page.drawLine({ start: { x: 20, y: 20 }, end: { x: 180, y: 20 } });
    const doc = await open(await pdf.save());
    expect(await ink(doc)).toBeGreaterThan(0);
    expect(asked).toEqual([]);
  });

  it("with an address set, a standard font that did not arrive is refused", async () => {
    const { PDFDocument, StandardFonts } = await import("pdf-lib");
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.ZapfDingbats);
    pdf.addPage([200, 150]).drawText("✓", { font, x: 50, y: 50, size: 60 });
    const { wasmUrl } = nodeAssetOptions();
    blocked = /standard_fonts/;
    const doc = await open(await pdf.save(), {
      standardFontDataUrl: wasmUrl.replace("/wasm/", "/standard_fonts/"),
      useSystemFonts: false,
    });
    await expect(ink(doc)).rejects.toThrow(PdfPartMissingError);
    blocked = null;
    expect(await ink(doc)).toBeGreaterThan(0);
  });
});

it("every part we ship is taken for one, and a web page is not", async () => {
  const { wasmUrl, cMapUrl } = nodeAssetOptions();
  let parts = 0;
  for (const base of [wasmUrl, cMapUrl])
    for (const name of await readdir(fileURLToPath(base))) {
      if (!/\.(wasm|js|bcmap)$/.test(name)) continue;
      parts += 1;
      const bytes = new Uint8Array(await readFile(fileURLToPath(base + name)));
      expect(isPart(name, bytes), name).toBe(true);
      // Cut short. A map's format does not show it.
      if (!name.endsWith(".bcmap"))
        expect(isPart(name, bytes.subarray(0, bytes.length / 2)), name).toBe(
          false,
        );
      for (const page of ["", "<!doctype html>", "\n <html>", '{"error":1}'])
        expect(isPart(name, new TextEncoder().encode(page)), name).toBe(false);
    }
  expect(parts).toBeGreaterThan(160);
  // A font has many shapes: only what is plainly a page is refused.
  expect(isPart("x.pfb", new TextEncoder().encode(" <html>"))).toBe(false);
  expect(isPart("x.pfb", new Uint8Array([0x80, 1]))).toBe(true);
});

it("the grace is long enough for a page and short for a person", () => {
  expect(PART_GRACE_MS).toBeGreaterThanOrEqual(500);
  expect(PART_GRACE_MS).toBeLessThanOrEqual(2000);
});
