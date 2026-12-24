/**
 * pdf.js, made to say so when a part of it did not arrive.
 *
 * pdf.js fetches parts while it works: a character map for Chinese, Japanese
 * or Korean text whose font is not in the file, and a decoder for JPEG 2000,
 * JBIG2 and fax pictures. When one does not come it does NOT fail. Read in
 * 6.2.108, and held by `pdfjs-parts.pdfjs.test.ts` on the shipped build:
 *
 *  - map: the font becomes an error font. Its text is not drawn and is not in
 *    `getTextContent`, and both resolve. The document keeps the error font,
 *    so a second try asks for nothing;
 *  - decoder: pdf.js next imports a script version of it, and with that one
 *    the picture is whole. When neither comes the picture is nothing and the
 *    render resolves. The worker keeps "no decoder", and the document keeps a
 *    list of failed pictures that not even `cleanup()` empties;
 *  - standard font (Symbol, ZapfDingbats): the text is drawn in a font of the
 *    visitor's computer. We never ship those files (`standardFontDataUrl` is
 *    unset on purpose, `PDFJS_UNSET_ASSET_OPTIONS`), so that refusal is the
 *    substitution working and is NOT a missing part. With an address set, a
 *    font that does not come is one. The colour-profile module is not asked
 *    for in this set-up.
 *
 * So pdf.js is never told that a part failed: its request is HELD, and the
 * page operation that waits for it is refused here with `PdfPartMissingError`.
 * Nothing wrong is ever cached, and an operation that does finish is whole.
 * The next operation asks for the held part again; when it comes, the request
 * is answered and pdf.js goes on as if the part had only been slow. Closing a
 * document lets go of its request for a map, failed or still on its way:
 * pdf.js does not finish closing while one is open.
 *
 * The request for a DECODER is one for all documents of the page, and pdf.js
 * sends it through the document opened LAST, whichever one needs it. Two
 * things follow. To let it go for a document that closes would answer "no
 * picture" to the others, which they keep: a blank page that nothing reports
 * (an image mask leaves no trace), and a "Try again" that never works. So
 * such a document is closed for its caller at once, and for pdf.js only when
 * the decoder has come or the last document has closed (`waiting`). And with the
 * last one closed a later request reaches nobody, so its drawing never ends:
 * while others stay open, an empty document takes its place.
 *
 * Even when nobody is left, the decoder's request is never answered "no":
 * pdf.js would import the script version at once, with the network still down,
 * and the worker remembers a failed import for its whole life. Every picture
 * after that was blank in a browser that gets only the script. It stays
 * unanswered instead: closing makes pdf.js forget it, and the next document
 * asks anew. A page that was waiting for a stencil keeps its document from
 * closing in the worker; then the worker is ended (`endStuck`), and the next
 * document starts another.
 *
 * `loadPdfjs` hands this out in place of pdf.js, so a tool gets all of it by
 * opening a PDF the only way there is (`pdfjs-parts-callers.test.ts`).
 */
import { PdfPartMissingError } from "./part-missing";

type PartKind = "cMapUrl" | "standardFontDataUrl" | "wasmUrl";
type PartUrls = Partial<Record<PartKind, string | null>>;

/**
 * How long an operation may go on WITHOUT A STEP FORWARD after a part failed.
 * One that waits for the part takes none and never ends by itself. One that
 * does not need it, like a page of heavy line drawing, goes on taking them
 * for as long as it needs. A read reports no steps, so it has this long.
 */
export const PART_GRACE_MS = 1000;
/**
 * The grace is counted in looks, not read off a clock: a drawing step that
 * blocks the page for a second is one look, not the whole grace.
 */
const GRACE_LOOKS = 4;

/** One page operation: a render, or a read. */
interface Operation {
  draws: boolean;
  /** A number that changes while the operation moves forward. */
  steps(): number;
  refuse(): void;
}

interface OpenDocument {
  running: Set<Operation>;
  /** It has drawn, so the worker may be decoding for it. */
  drew: boolean;
  /** Closed with a decoder's request open: pdf.js may never finish it. */
  stuck: boolean;
}

/** A request of pdf.js that has no answer yet. */
interface HeldPart {
  /** The document that needs it; absent for a decoder, which serves them all. */
  owner?: OpenDocument;
  /** The document pdf.js sent the request through. */
  through: OpenDocument;
  /** Set while the part is asked for: stops waiting for it. */
  asking: (() => void) | null;
  ask(): void;
  /** Nobody waits for it any more. pdf.js is told only about a map. */
  letGo(): void;
}

interface ObjectPool {
  get(id: string, use: (value: unknown) => void): unknown;
}

interface OperatorList {
  fnArray: number[];
  argsArray: unknown[];
}

interface RenderTaskLike {
  promise: Promise<unknown>;
  cancel(): void;
  onContinue: ((next: () => void) => void) | null;
}

interface PageLike {
  /** pdf.js's own state of what it is listing for the page. */
  _intentStates?: Map<string, { operatorList?: OperatorList | null }>;
  objs: ObjectPool;
  commonObjs: ObjectPool;
  render(params: unknown): RenderTaskLike;
  getOperatorList(params?: { listOnly?: boolean }): Promise<OperatorList>;
  getTextContent(params?: unknown): Promise<unknown>;
  getAnnotations(params?: unknown): Promise<unknown>;
}

interface DocLike {
  getPage(page: number): Promise<PageLike>;
  cleanup(keepLoadedFonts?: boolean): Promise<void>;
}

interface TaskLike {
  promise: Promise<DocLike>;
  destroy(): Promise<void>;
}

interface PdfjsLike {
  getDocument(src: object): TaskLike;
  OPS: { dependency: number };
}

/** The smallest document pdf.js opens. */
const EMPTY_PDF =
  "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n" +
  "2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n" +
  "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 9 9]>>endobj\n" +
  "trailer<</Root 1 0 R>>";

/** Addresses that failed: asked for past the HTTP cache the next time. */
const failed = new Set<string>();

/**
 * Whether `bytes` can be the part at `url`, by what every one of its kind has
 * at the same place. A sign-in page answered instead (a hotel's network) is a
 * part that did not come, whatever type it is sent as: pdf.js would swallow it.
 *
 * A decoder that was cut short is refused too. A MAP that was cut short and
 * still sent as a complete answer is not noticed: its format does not say how
 * long it is. A cut on the way makes `fetch` fail, so only a proxy that
 * rewrites answers could do that.
 */
export function isPart(url: string, bytes: Uint8Array): boolean {
  const text = (from: number, to?: number) =>
    String.fromCharCode(...bytes.subarray(from, to));
  if (url.endsWith(".wasm")) {
    const whole = bytes as Uint8Array<ArrayBuffer>;
    return WebAssembly.validate(whole);
  }
  // A byte of flags, and then the same two that open its copyright note.
  if (url.endsWith(".bcmap")) return text(1, 3) === "\xe0R";
  if (url.endsWith(".js")) return text(-200).includes("export default");
  return bytes.length > 0 && !/^\s*</.test(text(0, 100));
}

/**
 * How long a part may send NOTHING. A request with no answer never fails by
 * itself, and until 2026-12-24 a tool that waited for one was busy for good.
 * It is not a limit on the whole part: on a slow line the largest one, 450 KB
 * before compression, takes longer than this and still comes.
 */
export const PART_WAIT_MS = 30_000;

/**
 * The same for a decoder's script version when the decoder itself was not
 * answered: that one is not likely to be answered either, and with two whole
 * waits the visitor sat for a minute. One that was refused at once leaves the
 * script version the whole time.
 */
export const SECOND_WAIT_MS = 5_000;

/** One request for a part, shared by every document that asks for it. */
interface PartRequest {
  part: Promise<Uint8Array | null>;
  /** How many wait for it. */
  waits: number;
  /** Ends the fetch; gone once the server has begun to answer. */
  unanswered?: AbortController;
  /** The last fetch was given up because nothing came. */
  silent?: boolean;
  /** Ended because nobody waited any more. */
  left?: boolean;
}
const requested = new Map<string, PartRequest>();

/** Fetch one part; anything else that answers is a failure too. */
async function fetchPart(
  url: string,
  request: PartRequest,
  wait = PART_WAIT_MS,
): Promise<Uint8Array> {
  const silent = new AbortController();
  request.unanswered = silent;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const heard = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      request.silent = true;
      silent.abort();
    }, wait);
  };
  try {
    heard();
    const answer = await fetch(url, {
      cache: failed.has(url) ? "reload" : "default",
      signal: silent.signal,
    });
    request.unanswered = undefined;
    heard();
    const coming = answer.body?.pipeThrough(
      new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
        transform(piece, out) {
          heard();
          out.enqueue(piece);
        },
      }),
    );
    const bytes = new Uint8Array(await new Response(coming).arrayBuffer());
    if (!answer.ok || !isPart(url, bytes))
      throw new Error(`${answer.status}, not the part: ${url}`);
    failed.delete(url);
    return bytes;
  } catch (err) {
    if (!request.left) failed.add(url);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The part, or `null` for a decoder whose script version is there to be used:
 * refused, pdf.js imports that one by itself. A browser that cannot run wasm
 * always uses the script, so there that is the part to ask about.
 */
async function findPart(
  url: string,
  request: PartRequest,
): Promise<Uint8Array | null> {
  const decoder = url.endsWith(".wasm");
  if (!decoder || typeof WebAssembly !== "undefined")
    try {
      return await fetchPart(url, request);
    } catch (err) {
      if (!decoder || request.left) throw err;
    }
  await fetchPart(
    url.replace(".wasm", "_nowasm_fallback.js"),
    request,
    request.silent ? SECOND_WAIT_MS : PART_WAIT_MS,
  );
  return null;
}

/**
 * Wait for the part at `url`. `leave` is for one that stops waiting: when it
 * was the last, a request with no answer yet is ended. Left open, it held the
 * browser's cache entry, and the visitor's next try waited 20 seconds for it.
 * One that is being answered goes on, into the cache.
 */
function waitForPart(url: string): {
  part: Promise<Uint8Array | null>;
  leave(): void;
} {
  let request = requested.get(url);
  if (!request) {
    const started = { waits: 0 } as PartRequest;
    started.part = findPart(url, started).finally(() => {
      if (requested.get(url) === started) requested.delete(url);
    });
    requested.set(url, started);
    request = started;
  }
  const mine = request;
  mine.waits += 1;
  return {
    part: mine.part,
    leave() {
      mine.waits -= 1;
      if (mine.waits > 0 || !mine.unanswered) return;
      mine.left = true;
      requested.delete(url);
      mine.unanswered.abort();
    },
  };
}

/** `pdfjs`, with the check above on every document it opens. */
export function withPartCheck<M extends object>(pdfjs: M): M {
  const { getDocument, OPS } = pdfjs as unknown as PdfjsLike;
  const documents = new Set<OpenDocument>();
  const held = new Set<HeldPart>();
  const requests = new Set<HeldPart>();
  /** Closed for their callers; pdf.js still needs them for a decoder. */
  const waiting = new Map<OpenDocument, () => Promise<void>>();
  /** The document pdf.js asks for decoders through. */
  let latest: OpenDocument | null = null;
  let standIn: { owner: OpenDocument; task: TaskLike } | null = null;
  /** Closing in pdf.js, and not done yet. */
  const ending = new Set<OpenDocument>();
  /** The worker the documents open in, when the caller names one. */
  let worker: { destroy(): void } | undefined;

  /**
   * End the worker when only documents that may never finish closing are left
   * in it. A document that opens or closes meanwhile keeps it until it is done.
   */
  const endStuck = () => {
    if (documents.size > 0 || ending.size === 0) return;
    if (![...ending].every((owner) => owner.stuck)) return;
    ending.clear();
    worker?.destroy();
  };

  /** `part` did not come: what takes no step for the grace is refused. */
  const partFailed = (part: HeldPart) => {
    held.add(part);
    let watched = [...(part.owner ? [part.owner] : documents)].flatMap(
      ({ running }) =>
        [...running]
          .filter((operation) => part.owner || operation.draws)
          .map((operation) => ({
            running,
            operation,
            steps: operation.steps(),
            still: 0,
          })),
    );
    const look = () => {
      watched = watched.filter((one) => one.running.has(one.operation));
      if (!held.has(part) || watched.length === 0) return;
      for (const one of watched) {
        const steps = one.operation.steps();
        one.still = steps === one.steps ? one.still + 1 : 0;
        one.steps = steps;
        if (one.still === GRACE_LOOKS) one.operation.refuse();
      }
      setTimeout(look, PART_GRACE_MS / GRACE_LOOKS);
    };
    setTimeout(look, PART_GRACE_MS / GRACE_LOOKS);
  };

  const factoryFor = (owner: OpenDocument) =>
    class {
      constructor(private readonly urls: PartUrls) {}

      fetch({ kind, filename }: { kind: PartKind; filename: string }) {
        const base = this.urls[kind];
        return new Promise<Uint8Array>((resolve, reject) => {
          // Left out on purpose: pdf.js draws with what the computer has.
          if (!base) return reject(new Error(kind));
          const settle = () => {
            held.delete(part);
            requests.delete(part);
            // After the answer has been sent: it goes through one of them.
            if (!part.owner)
              setTimeout(() => {
                for (const close of [...waiting.values()]) void close();
              });
          };
          const part: HeldPart = {
            owner: kind === "wasmUrl" ? undefined : owner,
            through: owner,
            asking: null,
            ask() {
              if (part.asking) return;
              const { part: found, leave } = waitForPart(`${base}${filename}`);
              part.asking = leave;
              void found
                .then(
                  (bytes) => {
                    const wanted = requests.has(part);
                    settle();
                    if (bytes) resolve(bytes);
                    // Let go of: see `letGo`.
                    else if (wanted) reject(new Error("script-version"));
                  },
                  () => {
                    // Closed while it was asked for: nobody waits any more.
                    if (requests.has(part)) partFailed(part);
                  },
                )
                .finally(() => (part.asking = null));
            },
            letGo() {
              settle();
              part.asking?.();
              // A decoder stays unanswered: "no" would spoil the worker.
              if (part.owner) reject(new Error("closed"));
            },
          };
          requests.add(part);
          part.ask();
        });
      }
    };

  /** Run one page operation, and refuse it when a part it needs is missing. */
  const run = <T>(
    owner: OpenDocument,
    draws: boolean,
    work: Promise<T>,
    steps: () => number = () => 0,
    cancel?: () => void,
  ): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const operation: Operation = {
        draws,
        steps,
        refuse() {
          owner.running.delete(operation);
          reject(new PdfPartMissingError());
          cancel?.();
        },
      };
      owner.running.add(operation);
      if (draws) owner.drew = true;
      work.finally(() => owner.running.delete(operation)).then(resolve, reject);
      // Ask again for what is missing: this may be the visitor's next try.
      for (const part of held)
        if (part.owner ? part.owner === owner : draws) part.ask();
      if (waiting.has(owner)) operation.refuse();
    });

  const watchPage = (page: PageLike, owner: OpenDocument) => {
    const draw = page.render.bind(page);
    const getOperatorList = page.getOperatorList.bind(page);
    const getTextContent = page.getTextContent.bind(page);
    const getAnnotations = page.getAnnotations.bind(page);

    /** How much of the page's list has come so far. */
    const listed = () =>
      [...(page._intentStates?.values() ?? [])].reduce(
        (sum, { operatorList }) => sum + (operatorList?.fnArray.length ?? 0),
        0,
      );

    page.render = (params) => {
      const task = draw(params);
      // pdf.js draws in short turns and asks here before each one.
      let turns = 0;
      let theirs = task.onContinue;
      const turn = (next: () => void) => {
        turns += 1;
        if (theirs) theirs(next);
        else next();
      };
      Object.defineProperty(task, "onContinue", {
        get: () => turn,
        set: (value: typeof theirs) => (theirs = value),
      });
      const promise = run(
        owner,
        true,
        task.promise,
        () => turns + listed(),
        () => task.cancel(),
      );
      // As pdf.js does: a caller that only cancels never reads it.
      promise.catch(() => {});
      Object.defineProperty(task, "promise", { value: promise });
      return task;
    };

    // The list comes before the pictures it names. Whoever reads the list
    // reads those next, so they are waited for here, where they can be
    // refused: waiting for one outside would never end. A caller that reads
    // the list and no picture says `listOnly`. The list itself still waits
    // for the decoder of a STENCIL (an image mask): pdf.js decodes that one
    // while it lists the page. A caller that must not wait for it opens the
    // file with `NO_PICTURES` (./wasm-assets).
    page.getOperatorList = (params) =>
      run(
        owner,
        true,
        getOperatorList(params).then(async (list) => {
          if (params?.listOnly) return list;
          const ids = list.fnArray.flatMap((fn, at) =>
            fn === OPS.dependency ? (list.argsArray[at] as string[]) : [],
          );
          await Promise.all(
            ids.map(
              (id) =>
                new Promise((resolve) =>
                  (id.startsWith("g_") ? page.commonObjs : page.objs).get(
                    id,
                    resolve,
                  ),
                ),
            ),
          );
          return list;
        }),
        listed,
      );

    page.getTextContent = (params) => run(owner, false, getTextContent(params));
    // It reads the text of the page's comments, each in its own font.
    page.getAnnotations = (params) => run(owner, false, getAnnotations(params));
  };

  const watchDocument = (doc: DocLike, owner: OpenDocument) => {
    const seen = new WeakSet<PageLike>();
    const getPage = doc.getPage.bind(doc);
    const cleanup = doc.cleanup.bind(doc);
    // Called just before closing. pdf.js skips it for a closed document, and
    // complains about the page that is still drawing in one that waits.
    doc.cleanup = (keepLoadedFonts) =>
      cleanup(keepLoadedFonts).catch((err: unknown) => {
        if (documents.has(owner)) throw err;
      });
    doc.getPage = async (number) => {
      const page = await getPage(number);
      if (!seen.has(page)) {
        seen.add(page);
        watchPage(page, owner);
      }
      return page;
    };
  };

  /** Is a decoder on its way through `owner`, or to a picture of it? */
  const decoding = (owner: OpenDocument) =>
    [...requests].some(
      (part) => !part.owner && (owner.drew || part.through === owner),
    );

  const newDocument = (): OpenDocument => ({
    running: new Set(),
    drew: false,
    stuck: false,
  });

  /** Let go of the requests of `owner`; of the decoders' with none given. */
  const letGo = (owner?: OpenDocument) => {
    for (const part of [...requests]) if (part.owner === owner) part.letGo();
  };

  /** Close the stand-in, once no answer has to go through it. */
  const endStandIn = async () => {
    if (!standIn) return;
    const { owner, task } = standIn;
    standIn = null;
    const end = async () => {
      if (decoding(owner)) waiting.set(owner, end);
      else {
        waiting.delete(owner);
        ending.add(owner);
        // Closed while it opens, pdf.js would never settle the opening.
        await task.promise.catch(() => {});
        await task.destroy().catch(() => {});
        ending.delete(owner);
      }
    };
    await end();
  };

  /** Before `owner` closes: see to it that others can still get a decoder. */
  const handOver = async (owner: OpenDocument, src: object) => {
    if (latest !== owner) return;
    await endStandIn();
    if (latest !== owner) return;
    latest = newDocument();
    const task = getDocument({
      ...src,
      data: new TextEncoder().encode(EMPTY_PDF),
      BinaryDataFactory: factoryFor(latest),
    });
    standIn = { owner: latest, task };
    await task.promise.catch(() => {});
  };

  const checked = (src: object): TaskLike => {
    const owner = newDocument();
    documents.add(owner);
    worker = (src as { worker?: typeof worker }).worker;
    latest = owner;
    const task = getDocument({ ...src, BinaryDataFactory: factoryFor(owner) });
    const destroy = task.destroy.bind(task);
    let closing: Promise<void> | null = null;
    const close = async (): Promise<void> => {
      documents.delete(owner);
      waiting.delete(owner);
      ending.add(owner);
      if (documents.size > 0 && !decoding(owner)) await handOver(owner, src);
      const waits = decoding(owner);
      if (waits) for (const operation of [...owner.running]) operation.refuse();
      if (waits && documents.size > 0) {
        ending.delete(owner);
        waiting.set(owner, close);
        letGo(owner);
        return;
      }
      // The last one, or nobody decodes for it: pdf.js can close it now.
      owner.stuck ||= waits;
      if (documents.size === 0) {
        for (const other of waiting.keys()) other.stuck = true;
        letGo();
      }
      const closed = destroy().finally(() => ending.delete(owner));
      letGo(owner);
      if (owner.stuck) {
        // Not waited for: a page that waits for a stencil never lets go.
        closed.catch(() => {});
        setTimeout(endStuck, PART_GRACE_MS);
      } else await closed;
      if (documents.size === 0) await endStandIn();
      if (!owner.stuck) endStuck();
    };
    task.destroy = () => (closing ??= close());
    // Registered before any caller's, so it runs before theirs.
    task.promise.then(
      (doc) => watchDocument(doc, owner),
      () => {},
    );
    return task;
  };
  return { ...pdfjs, getDocument: checked } as M;
}
