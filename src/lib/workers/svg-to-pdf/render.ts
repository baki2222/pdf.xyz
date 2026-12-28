/**
 * Draws each SVG in Chromium and prints it, one PDF of one page each.
 *
 * WHY AS A PICTURE (measured 2026-12-27 on 48 drawings against opening
 * the file as a page and against writing it into one): an SVG shown as an
 * image runs no script and may load nothing, by the browser's own rule, and
 * its lines still print as lines and its text as text. The other two ways were
 * no closer to the screen and switched print-only styles on.
 *
 * Scripts are off besides, every request is answered here or refused, and both
 * pages' own policy lets them load nothing but the drawing.
 */
import type { CdpConnection, CdpEvent } from "../html-render/cdp";
import { RenderMemoryError } from "../html-render/memory-watch";
import {
  instrument,
  noScripts,
  printToPdf,
  type ChromiumWorkRunner,
} from "../html-render/native";
import type { DrawingLayout } from "./layout";
import { MAX_PAGE_POINTS, POINTS_PER_PX, SPARE_POINTS } from "./layout";
import {
  FONT_PROBE_CLASS,
  INSPECT,
  LOOK,
  type Inspection,
  type Look,
} from "./page-script";

/** Never resolved: `.invalid` exists nowhere, and every request is caught. */
export const DRAWING_ORIGIN = "https://drawing.pdf.xyz.invalid/";
const READING_URL = `${DRAWING_ORIGIN}reading`;
const PAGE_URL = `${DRAWING_ORIGIN}page`;
const DRAWING_URL = `${DRAWING_ORIGIN}drawing.svg`;

/**
 * Chromium prints a repeated pattern as a picture of 72 dots an inch and at
 * most a million dots (measured), whatever scale it is told. So a drawing with
 * one is printed on a sheet this many times larger, and `./join` brings it
 * back: a small fill comes out at 288 dots an inch, one as large as an A4 page
 * at about 100. Not one with a filter or a mask: those are already 300, and
 * would weigh sixteen times as much. Nor one with lines that keep their width
 * at every scale: they came back four times too thin.
 */
const PATTERN_ZOOM = 4;

function zoomFor(
  { patterns, effects, steady }: SoundInspection,
  { page: { width, height } }: DrawingLayout,
): number {
  return patterns && !effects && !steady
    ? Math.max(
        1,
        Math.min(PATTERN_ZOOM, MAX_PAGE_POINTS / Math.max(width, height)),
      )
    : 1;
}

export type SoundInspection = Extract<Inspection, { ok: true }>;

export interface PrintedDrawing {
  inspection: SoundInspection;
  layout: DrawingLayout;
  /** Fonts drawn in another one, in the order the drawing first asks. */
  replacedFonts: { wanted: string; used: string }[];
  look: Look;
  /** The PDF is this many times larger than its page is to be. */
  zoom: number;
  pdf: Uint8Array;
}

export type DrawingRun =
  | { ok: true; drawing: PrintedDrawing }
  | { ok: false; refusal: Extract<Inspection, { ok: false }> }
  /**
   * The page's process ended: too much memory at once, or groups more than
   * about a thousand deep (seen 2026-12-28 on Windows).
   */
  | { ok: false; refusal: { reason: "page_ended" } }
  /** The browser was stopped: it held more than one job may. */
  | { ok: false; refusal: { reason: "too_much_memory" } };

/** `pixels`: the size is in px, whose length on paper is a choice. */
export type PlaceDrawing = (
  width: number,
  height: number,
  pixels: boolean,
) => DrawingLayout;

export interface DrawingPrinter {
  /**
   * Stops at the first drawing that cannot be printed: its answer is the last
   * of the list. `started` is told which one is being drawn, so a time limit
   * can name it.
   */
  print(
    drawings: readonly string[],
    place: PlaceDrawing,
    run?: { signal?: AbortSignal; started?: (index: number) => void },
  ): Promise<DrawingRun[]>;
}

const page = (head: string, body: string, policy: string) => ({
  contentType: "text/html; charset=utf-8",
  policy,
  body: `<!doctype html><html><head><title>.</title>${head}</head><body>${body}</body></html>`,
});

/** The page the drawing is read on: it may load nothing, not even the drawing. */
const READING_PAGE = page(
  "",
  "",
  "default-src 'none'; style-src 'unsafe-inline'",
);

/**
 * The picture hangs in an SVG frame because a page's own `<img>` is moved and
 * stretched to whole px: a 100 mm line came out 100.1 mm long (measured).
 */
function printPage({ page: sheet, box }: DrawingLayout, zoom: number) {
  const px = (points: number) => (points / POINTS_PER_PX) * zoom;
  return page(
    "<style>html,body{margin:0}svg{display:block}</style>",
    `<svg width="${Math.ceil(px(sheet.width))}" height="${Math.ceil(px(sheet.height))}"><image href="${DRAWING_URL}" x="${px(box.x)}" y="${px(box.y)}" width="${px(box.width)}" height="${px(box.height)}"/></svg>`,
    `default-src 'none'; style-src 'unsafe-inline'; img-src ${DRAWING_URL}`,
  );
}

const loose = (name: string) =>
  name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

export function createDrawingPrinter(
  runner: ChromiumWorkRunner,
  limits: { maxOutputBytes: number },
  seams: { onRequest?: (request: { url: string }) => void } = {},
): DrawingPrinter {
  async function printAll(
    cdp: CdpConnection,
    drawings: readonly string[],
    place: PlaceDrawing,
    started: ((index: number) => void) | undefined,
    out: DrawingRun[],
  ): Promise<void> {
    /** What the two pages and the drawing are, while they are being loaded. */
    const served = new Map<
      string,
      { contentType: string; policy?: string; body: string }
    >();
    const loaded = new Map<string, () => void>();
    let crash: () => void = () => {};
    const crashed = new Promise<"crashed">((resolve) => {
      crash = () => resolve("crashed");
    });
    cdp.on((event: CdpEvent) => {
      const { sessionId } = event;
      if (event.method === "Fetch.requestPaused") {
        const { requestId, request } = event.params as {
          requestId: string;
          request: { url: string };
        };
        const hit = served.get(request.url);
        if (!hit) seams.onRequest?.({ url: request.url });
        void (
          hit
            ? cdp.send(
                "Fetch.fulfillRequest",
                {
                  requestId,
                  responseCode: 200,
                  responseHeaders: [
                    { name: "Content-Type", value: hit.contentType },
                    ...(hit.policy
                      ? [
                          {
                            name: "Content-Security-Policy",
                            value: hit.policy,
                          },
                        ]
                      : []),
                  ],
                  body: Buffer.from(hit.body).toString("base64"),
                },
                sessionId,
              )
            : cdp.send(
                "Fetch.failRequest",
                { requestId, errorReason: "BlockedByClient" },
                sessionId,
              )
        ).catch(() => {});
      } else if (event.method === "Page.loadEventFired") {
        if (sessionId) loaded.get(sessionId)?.();
      } else if (
        event.method === "Inspector.targetCrashed" ||
        event.method === "Target.targetCrashed"
      )
        crash();
    });

    const open = async (url: string) => {
      const { targetId } = await cdp.send<{ targetId: string }>(
        "Target.createTarget",
        { url: "about:blank" },
      );
      const { sessionId } = await cdp.send<{ sessionId: string }>(
        "Target.attachToTarget",
        { targetId, flatten: true },
      );
      // Before the first request exists.
      await noScripts(cdp, sessionId);
      await instrument(cdp, sessionId, false);
      await cdp.send("Page.enable", {}, sessionId);
      await cdp.send("Inspector.enable", {}, sessionId);
      const done = new Promise<void>((resolve) =>
        loaded.set(sessionId, resolve),
      );
      const { frameId, errorText } = await cdp.send<{
        frameId: string;
        errorText?: string;
      }>("Page.navigate", { url }, sessionId);
      if (errorText) throw new Error(`navigation failed: ${errorText}`);
      await done;
      loaded.delete(sessionId);
      const { executionContextId } = await cdp.send<{
        executionContextId: number;
      }>("Page.createIsolatedWorld", { frameId }, sessionId);
      return {
        sessionId,
        /** Our own code beside the page; the drawing's never runs. */
        call: async <T>(code: string, ...values: unknown[]): Promise<T> => {
          const { result, exceptionDetails } = await cdp.send<{
            result: { value: T };
            exceptionDetails?: { exception?: { description?: string } };
          }>(
            "Runtime.callFunctionOn",
            {
              functionDeclaration: code,
              executionContextId,
              arguments: values.map((value) => ({ value })),
              awaitPromise: true,
              returnByValue: true,
            },
            sessionId,
          );
          if (exceptionDetails)
            throw new Error(
              `in the page: ${exceptionDetails.exception?.description ?? "threw"}`,
            );
          return result.value;
        },
        close: () =>
          cdp.send("Target.closeTarget", { targetId }).catch(() => {}),
      };
    };

    /** Which font each probe on the page was drawn in, against the one asked for. */
    const replaced = async (sessionId: string, fonts: readonly string[]) => {
      if (fonts.length === 0) return [];
      await cdp.send("DOM.enable", {}, sessionId);
      await cdp.send("CSS.enable", {}, sessionId);
      const { root } = await cdp.send<{ root: { nodeId: number } }>(
        "DOM.getDocument",
        { depth: 0 },
        sessionId,
      );
      const { nodeIds } = await cdp.send<{ nodeIds: number[] }>(
        "DOM.querySelectorAll",
        { nodeId: root.nodeId, selector: `.${FONT_PROBE_CLASS}` },
        sessionId,
      );
      const out: { wanted: string; used: string }[] = [];
      for (const [i, wanted] of fonts.entries()) {
        const used: { familyName: string; postScriptName?: string }[] = [];
        for (const nodeId of nodeIds.slice(2 * i, 2 * i + 2)) {
          const { fonts: drawn } = await cdp.send<{
            fonts: {
              familyName: string;
              postScriptName?: string;
              glyphCount: number;
            }[];
          }>("CSS.getPlatformFontsForNode", { nodeId }, sessionId);
          used.push(...drawn.sort((a, b) => b.glyphCount - a.glyphCount));
        }
        const asked = loose(wanted);
        const found = used.some(
          (f) =>
            loose(f.familyName) === asked ||
            loose(f.postScriptName ?? "") === asked,
        );
        // The drawing's own letters say best what stands in for it.
        const instead = used.at(-1)?.familyName;
        if (!found && instead) out.push({ wanted, used: instead });
      }
      return out;
    };

    const printOne = async (
      text: string,
      room: number,
    ): Promise<DrawingRun> => {
      served.clear();
      served.set(READING_URL, READING_PAGE);
      const reading = await open(READING_URL);
      const inspection = await reading.call<Inspection>(INSPECT, text);
      if (!inspection.ok) {
        await reading.close();
        return { ok: false, refusal: inspection };
      }
      const replacedFonts = await replaced(reading.sessionId, inspection.fonts);
      await reading.close();

      const layout = place(
        inspection.width,
        inspection.height,
        inspection.pixels,
      );
      served.clear();
      const zoom = zoomFor(inspection, layout);
      served.set(PAGE_URL, printPage(layout, zoom));
      served.set(DRAWING_URL, {
        contentType: "image/svg+xml; charset=utf-8",
        body: inspection.text ?? text,
      });
      const sheet = await open(PAGE_URL);
      const look = await sheet.call<Look>(
        LOOK,
        DRAWING_URL,
        layout.box.width / POINTS_PER_PX,
        layout.box.height / POINTS_PER_PX,
      );
      const pdf = await printToPdf(
        cdp,
        sheet.sessionId,
        {
          printBackground: true,
          preferCSSPageSize: false,
          paperWidth: (layout.page.width * zoom + SPARE_POINTS) / 72,
          paperHeight: (layout.page.height * zoom + SPARE_POINTS) / 72,
          marginTop: 0,
          marginBottom: 0,
          marginLeft: 0,
          marginRight: 0,
        },
        room,
        // Its clock is never stopped, so it needs no help to run.
        { isLoading: () => false, spend: async () => {} },
      );
      await sheet.close();
      return {
        ok: true,
        drawing: { inspection, layout, replacedFonts, look, zoom, pdf },
      };
    };

    let printed = 0;
    for (const [index, text] of drawings.entries()) {
      started?.(index);
      const run = await Promise.race([
        printOne(text, limits.maxOutputBytes - printed),
        crashed,
      ]);
      if (run === "crashed") {
        out.push({ ok: false, refusal: { reason: "page_ended" } });
        break;
      }
      out.push(run);
      if (!run.ok) break;
      printed += run.drawing.pdf.byteLength;
    }
  }

  return {
    async print(drawings, place, run = {}) {
      const out: DrawingRun[] = [];
      try {
        await runner.withBrowser(run.signal, (cdp) =>
          printAll(cdp, drawings, place, run.started, out),
        );
      } catch (error) {
        if (!(error instanceof RenderMemoryError)) throw error;
        // It was drawing the one after those that are done.
        return [...out, { ok: false, refusal: { reason: "too_much_memory" } }];
      }
      return out;
    },
  };
}
