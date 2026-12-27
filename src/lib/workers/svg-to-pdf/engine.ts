/**
 * SVG to PDF: read each file within bounds (`./decode`), let Chromium measure,
 * draw and print it (`./render`), and join the pages (`./join`). One page for
 * each drawing, in the order the files came.
 *
 * One drawing that cannot be drawn stops the whole job, with its file's name
 * and the reason: a PDF that is short of a page looks like all of them.
 */
import { shownName, type LinkKind } from "@/lib/jobs/svg-to-pdf-results";
import {
  LINK_KINDS,
  MAX_NAMES_LISTED,
  type DrawingReport,
  type MissingLinks,
  type SvgToPdfResultMeta,
} from "@/lib/jobs/svg-to-pdf-results";
import {
  DEFAULT_DENSITY,
  densityCounts,
  DEFAULT_SVG_TO_PDF_OPTIONS,
  type SvgToPdfOptions,
} from "@/lib/jobs/svg-to-pdf-options";
import { rethrowIfAttemptAbort, signalOption } from "../attempt-abort";
import { describeByteCeiling } from "../engine-file-ceilings";
import {
  RenderOutputTooLargeError,
  RenderTimeoutError,
} from "../html-render/engine";
import { RenderMemoryError } from "../html-render/memory-watch";
import { ReadStoppedError } from "../isolate/stopped";
import { decodeDrawing, type DecodeRefusal } from "./decode";
import {
  joinDrawings,
  type JoinDrawings,
  type JoinedDrawings,
  type PageInk,
} from "./join";
import { layOut } from "./layout";
import { MAX_DRAWING_PARTS, SVG_MAX_UNPACKED_BYTES } from "./native-config";
import type { DrawingPrinter, DrawingRun, PrintedDrawing } from "./render";

export { SVG_TO_PDF_TOOL, SVG_TO_PDF_TOOLS } from "./tools";

export interface DrawingFile {
  name: string;
  bytes: Uint8Array;
}

export interface SvgToPdfDeps {
  printer?: DrawingPrinter;
  /** Joins the printed pages (defaults to {@link joinDrawings}, here). */
  join?: (
    job: JoinDrawings,
    parts: Uint8Array[],
    signal?: AbortSignal,
  ) => Promise<JoinedDrawings>;
  limits?: { maxInputBytes?: number; maxUnpackedBytes?: number };
}

export interface SvgToPdfRunMeta extends SvgToPdfResultMeta {
  engine: "chromium";
  inputBytes: number;
  outputBytes: number;
  pages: number;
}

export type SvgToPdfRun =
  | { ok: true; output: Uint8Array; meta: SvgToPdfRunMeta }
  | { ok: false; kind: "unsupported"; message: string }
  | { ok: false; kind: "too_large"; message: string }
  /** The same files get the same answer every time: final. */
  | { ok: false; kind: "refused"; reason: string; message: string }
  | { ok: false; kind: "failed"; message: string };

type PrintRefusal = Extract<DrawingRun, { ok: false }>["refusal"];
type Refusal =
  | DecodeRefusal
  | PrintRefusal
  | { reason: "nothing"; drawing: PrintedDrawing }
  | { reason: "white" }
  | { reason: "too_much_memory" }
  | { reason: "too_much_together"; limitBytes: number }
  | { reason: "broken" };

const NOTHING_MADE = "Nothing was converted.";

const listed = (names: readonly string[]) =>
  names.slice(0, 3).join(", ") + (names.length > 3 ? " and more" : "");

/** The sentence for each refusal: the one place it is written. */
export function drawingRefusalMessage(
  file: string,
  refusal: Refusal,
  linesBefore = 0,
): string {
  const name = shownName(file) || "This file";
  const say = (why: string) => `${name} ${why} ${NOTHING_MADE}`;
  switch (refusal.reason) {
    case "empty_file":
      return say("is empty: there is no drawing in it.");
    case "damaged_svgz":
      return say(
        "can't be unpacked: the compressed file is damaged or was cut off. Save it again from the program that made it.",
      );
    case "unpacked_too_large":
      return say(
        `unpacks to more than ${describeByteCeiling(refusal.limitBytes)}, the most one drawing may hold. Save a simpler version and try again.`,
      );
    case "too_much_together":
      return `With ${name} these drawings hold more than ${describeByteCeiling(refusal.limitBytes)} together, the most one job takes. ${NOTHING_MADE} Convert fewer drawings at a time.`;
    case "not_svg":
      return say(
        `is ${refusal.what} with the name of an SVG file, so there is no SVG drawing in it.`,
      );
    case "web_page":
      return say(
        "is a web page saved under the name of an SVG file. Open the page and save the picture itself, or use HTML to PDF.",
      );
    case "other_xml":
      return say(
        `is an XML file, but not an SVG: it starts with <${refusal.root}>.`,
      );
    case "not_xml":
      return say(
        refusal.line > 0
          ? `has an error on line ${refusal.line + linesBefore}${refusal.column > 0 ? `, character ${refusal.column}` : ""}, so the rest of it can't be read. Save it again from the program that made it.`
          : "is not written as an SVG file must be, so it can't be read. Save it again from the program that made it.",
      );
    case "no_size":
      return say(
        "says it is zero wide or zero high, so there is nothing to print. Give the drawing a size and save it again.",
      );
    case "too_many_parts":
      return say(
        `draws ${refusal.parts > 1e9 ? "more than a billion" : Math.round(refusal.parts).toLocaleString("en-US")} parts once every copy in it is counted, and the most is ${MAX_DRAWING_PARTS.toLocaleString("en-US")}. Save a simpler version, with fewer copies, and try again.`,
      );
    case "too_much_memory":
      return say(
        "needs more memory than our server gives one job. Save a simpler version, with fewer copies and effects, and try again.",
      );
    case "page_ended":
      return say(
        "stops the browser we print with. It needs too much memory, or its groups lie too deep inside each other. Save a simpler version, with fewer copies, groups and effects, and try again.",
      );
    case "white":
      return say(
        "holds only white shapes, which can't be seen on a white page. Give it a color or a background and save it again.",
      );
    case "broken":
      return say(
        "can't be drawn by the browser we print with. Save it again from the program that made it.",
      );
    case "nothing": {
      const { links, animated, scripted } = refusal.drawing.inspection;
      const away = [...links.pictures, ...links.drawings];
      if (away.length > 0)
        return say(
          `shows only what it links to, and that is not in the file: ${listed(linkNames(away))}. We don't fetch links. Save it with its pictures embedded and try again.`,
        );
      if (scripted)
        return say(
          "is drawn by a script, and we don't run scripts. Save the finished picture from your browser and try again.",
        );
      if (animated)
        return say(
          "is an animation that starts empty, and a PDF page shows its start.",
        );
      return say("has nothing to see in it: every page would be empty.");
    }
  }
}

/** The last part of each address, and nothing that could be a secret in it. */
function linkNames(addresses: readonly string[]): string[] {
  return addresses.map((address) => {
    const path = (address.split(/[?#]/, 1)[0] ?? "").replace(
      /^[a-z]{2,10}:\/\/[^/]*@/i,
      "",
    );
    const last = path.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
    let name = last;
    try {
      name = decodeURIComponent(last);
    } catch {
      // Not percent-encoded text: shown as written.
    }
    return shownName(name) || "a link without a name";
  });
}

function report(
  drawing: PrintedDrawing,
  options: SvgToPdfOptions,
): DrawingReport {
  const { inspection, layout, replacedFonts } = drawing;
  const links: Partial<Record<LinkKind, MissingLinks>> = {};
  for (const kind of LINK_KINDS) {
    const addresses = inspection.links[kind];
    if (addresses.length > 0)
      links[kind] = {
        count: addresses.length,
        names: linkNames(addresses.slice(0, MAX_NAMES_LISTED)),
      };
  }
  return {
    width: layout.page.width,
    height: layout.page.height,
    ...(layout.shrunkTo ? { shrunkTo: layout.shrunkTo * 100 } : {}),
    ...(Object.keys(links).length > 0 ? { links } : {}),
    ...(replacedFonts.length > 0 ? { fonts: replacedFonts } : {}),
    // Said only where it changes the size, and only once it is not chosen.
    ...(inspection.density &&
    densityCounts(options) &&
    options.density === DEFAULT_DENSITY
      ? { density: inspection.density }
      : {}),
    ...(inspection.patterns ? { patterns: true as const } : {}),
    ...(inspection.textInEffects ? { textInEffects: true as const } : {}),
    ...(inspection.joinedLetters ? { joinedLetters: true as const } : {}),
    ...(inspection.animated ? { animated: true as const } : {}),
    ...(inspection.scripted ? { scripted: true as const } : {}),
  };
}

const withoutExtension = (name: string) => name.replace(/\.svgz?$/i, "");

export async function runSvgToPdf(
  files: readonly DrawingFile[],
  deps: SvgToPdfDeps,
  options: SvgToPdfOptions = DEFAULT_SVG_TO_PDF_OPTIONS,
  signal?: AbortSignal,
): Promise<SvgToPdfRun> {
  const refused = (
    index: number,
    refusal: Refusal,
    linesBefore = 0,
  ): SvgToPdfRun => ({
    ok: false,
    kind: "refused",
    reason: refusal.reason,
    message: drawingRefusalMessage(files[index]!.name, refusal, linesBefore),
  });
  const limit = deps.limits?.maxInputBytes;
  for (const file of files)
    if (limit !== undefined && file.bytes.byteLength > limit)
      return {
        ok: false,
        kind: "too_large",
        message: `${shownName(file.name) || "This file"} is larger than ${describeByteCeiling(limit)}, the most SVG to PDF converts per file. ${NOTHING_MADE}`,
      };
  if (!deps.printer)
    return {
      ok: false,
      kind: "unsupported",
      message:
        "SVG to PDF needs the Chromium renderer, which is not installed in this environment.",
    };

  const texts: string[] = [];
  const linesBefore: number[] = [];
  const together = deps.limits?.maxUnpackedBytes ?? SVG_MAX_UNPACKED_BYTES;
  let left = together;
  for (const [i, file] of files.entries()) {
    const decoded = await decodeDrawing(file.bytes, left);
    if (!decoded.ok)
      return refused(
        i,
        i > 0 && decoded.refusal.reason === "unpacked_too_large"
          ? { reason: "too_much_together", limitBytes: together }
          : decoded.refusal,
      );
    left -= decoded.heldBytes;
    if (left < 0)
      return refused(i, { reason: "too_much_together", limitBytes: together });
    texts.push(decoded.text);
    linesBefore.push(decoded.linesBefore);
  }

  let at = 0;
  let runs: DrawingRun[];
  try {
    runs = await deps.printer.print(
      texts,
      (width, height, pixels) => layOut(width, height, options, pixels),
      { ...signalOption(signal), started: (index) => (at = index) },
    );
  } catch (error) {
    rethrowIfAttemptAbort(error);
    const name = shownName(files[at]!.name) || "This file";
    const others = files.length > 1 ? " Try it on its own, or" : "";
    if (error instanceof RenderTimeoutError)
      return {
        ok: false,
        kind: "refused",
        reason: "timeout",
        message: `${name} was still being drawn after ${Math.round(error.timeoutMs / 1000)} seconds, the most one job may take. ${NOTHING_MADE}${others ? `${others} save` : " Save"} a simpler version, with fewer copies and effects.`,
      };
    if (error instanceof RenderMemoryError)
      return refused(at, { reason: "too_much_memory" });
    if (error instanceof RenderOutputTooLargeError)
      return {
        ok: false,
        kind: "refused",
        reason: "output_too_large",
        message: `With ${name} the PDF came out larger than SVG to PDF returns. ${NOTHING_MADE}${others ? `${others} save` : " Save"} a simpler version.`,
      };
    return {
      ok: false,
      kind: "failed",
      message: `Chromium could not print ${name}.`,
    };
  }
  const drawings: PrintedDrawing[] = [];
  for (const [i, run] of runs.entries()) {
    if (!run.ok) return refused(i, run.refusal, linesBefore[i]);
    if (run.drawing.look === "broken") return refused(i, { reason: "broken" });
    drawings.push(run.drawing);
  }
  if (drawings.length !== files.length)
    return {
      ok: false,
      kind: "failed",
      message: "Chromium did not print every drawing.",
    };

  const doubtful = drawings.flatMap((d, i) => (d.look === "ink" ? [] : [i]));
  let joined: JoinedDrawings;
  try {
    joined = await (deps.join ?? joinDrawings)(
      {
        title:
          files.length === 1
            ? shownName(withoutExtension(files[0]!.name)) || null
            : null,
        pages: drawings.map((d) => ({ ...d.layout.page, zoom: d.zoom })),
        doubtful,
      },
      drawings.map((d) => d.pdf),
      signal,
    );
  } catch (error) {
    rethrowIfAttemptAbort(error);
    if (error instanceof ReadStoppedError)
      return {
        ok: false,
        kind: "refused",
        reason: `join_${error.at}`,
        message: `The pages took too much ${error.at === "timeout" ? "time" : "memory"} to join into one PDF. ${NOTHING_MADE} Convert fewer drawings at a time.`,
      };
    return {
      ok: false,
      kind: "failed",
      message: "The printed pages could not be joined into one PDF.",
    };
  }
  for (const [n, i] of doubtful.entries()) {
    const drawing = drawings[i]!;
    const ink: PageInk = joined.ink[n] ?? "nothing";
    // Seen by the canvas, a picture on the page is as empty as it said.
    const seen = ink === "picture" ? drawing.look : ink;
    if (seen === "nothing") return refused(i, { reason: "nothing", drawing });
    if (seen === "white") return refused(i, { reason: "white" });
  }
  return {
    ok: true,
    output: joined.bytes,
    meta: {
      engine: "chromium",
      inputBytes: files.reduce((n, f) => n + f.bytes.byteLength, 0),
      outputBytes: joined.bytes.byteLength,
      pages: joined.pages,
      drawings: drawings.map((d) => report(d, options)),
    },
  };
}
