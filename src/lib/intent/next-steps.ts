/**
 * Where a finished file can go next: the tools a result's "Continue with"
 * row offers, computed on the tool's SERVER page from the catalogue and
 * handed to the runner as plain data — never shipped as a graph.
 *
 * Every row is a promise that the tool opens this file, in this browser,
 * carried there by one click. So the candidates are DERIVED, not listed:
 *
 *  1. a tool that takes one of this tool's output formats, and that a
 *     hand-off can reach (`handoffCapabilityFor` — a tool with no
 *     in-browser runner has nothing to carry the file into yet);
 *  2. minus the tool itself, and its INVERSE — a converter's way back
 *     (PDF to JPG is never followed by JPG to PDF), plus the few
 *     same-format steps the format rule cannot see (a merge undone by a
 *     split, a flattened form sent to be filled);
 *  3. narrowed by policy where the output says so: after Sign PDF only the
 *     steps that finish a signed document; after Protect PDF and PDF to
 *     PDF/A nothing, with the reason said — on the result (`ContinueWith`,
 *     or a worker panel's `ResultCard`, which the page gives the same job).
 *
 * "Opens this file" has a SIZE half the formats cannot see: every target
 * carries its per-file ceiling (`ceilingBytes`, from `toolFileCeilingBytes`
 * — the figure the target's own page states and its gate refuses above),
 * and the row drops a target the output is larger than, saying why, rather
 * than offer a tool that refuses the file on arrival.
 *
 * Text, Markdown, image and archive outputs end up with nothing by rule 2
 * alone: only their inverses take them. Nothing here says so by name.
 *
 * ORDER: a curated `Tool.next`, then the tool's own `related` list, then
 * {@link PRIORITY}. The runner drops what the job has already been through
 * (the trail, known only in the browser) and what this run's actual output
 * cannot open, then shows {@link CONTINUE_SHOWN}.
 *
 * `next-steps.test.ts` holds every property above on the real catalogue,
 * with a positive control that the inverse assertion fails when the rule
 * is switched off.
 */
import {
  handoffCapabilityFor,
  type HandoffMode,
} from "@/lib/handoff/capability";
import type { HandoffOrigin } from "@/lib/handoff/origin";
import { normalizeFormatLabel } from "@/lib/jobs/mime-by-format";
import { getRunnerKind, type RunnerKind } from "@/lib/pdf/registry";
import { toolFileCeilingBytes } from "@/lib/tools/file-ceilings";
import type { ProcessingMode, Tool } from "@/lib/tools/types";
import { CONTINUE_SHOWN } from "./continue-shown";
import { toolAcceptsFormat, type FileFormat } from "./formats";

export { CONTINUE_SHOWN };

/** One tool a result may continue in — plain data, sent from the server. */
export interface ContinueTarget {
  readonly slug: string;
  readonly name: string;
  readonly processing: ProcessingMode;
  /** How the tool takes files: one, each of several, or several into one. */
  readonly mode: Exclude<HandoffMode, "none">;
  /**
   * Takes several files and makes ONE of the same kind (Merge PDF): the only
   * kind of tool a run that produced several files may continue in.
   */
  readonly combines: boolean;
  /**
   * The largest file the target opens, in bytes (`toolFileCeilingBytes`);
   * `null` when it takes no file of its own. A row whose output is larger
   * is not offered.
   */
  readonly ceilingBytes: number | null;
}

export interface ContinuePlan {
  /** Ranked, at most {@link CANDIDATES}; the runner filters, then shows four. */
  readonly targets: readonly ContinueTarget[];
  /** Why nothing is offered, when the output itself is the reason. */
  readonly none?: string;
}

/**
 * How many the server sends: enough that the trail and the run's own output
 * can drop some and still leave four, few enough to stay a short list.
 */
const CANDIDATES = 8;

/**
 * The order after a tool's own `next` and `related`: the steps people take
 * most often after a document is done, finishing steps first.
 */
const PRIORITY: readonly string[] = [
  "compress-pdf",
  "page-numbers",
  "sign-pdf",
  "merge-pdf",
  "watermark-pdf",
  "protect-pdf",
  "organize-pages",
  "split-pdf",
  "rotate-pdf",
  "edit-pdf",
  "flatten-pdf",
];

/**
 * After a signature, the steps that FINISH a signed document. Anything that
 * rewrites its pages (an edit, a watermark) would be a change after signing.
 */
export const FINISHING_STEPS: readonly string[] = [
  "flatten-pdf",
  "protect-pdf",
  "compress-pdf",
];
const FINISHING_ONLY: Readonly<Record<string, readonly string[]>> = {
  "sign-pdf": FINISHING_STEPS,
  // A signature picture goes on a document in Sign PDF, which opens the
  // document and not the picture: the result links there itself. The tools
  // that take a PNG would make a PDF page of it, or read it for text.
  "signature-maker": [],
};

/**
 * The tools that FIX a file a tool could not open (an encrypted PDF, a
 * damaged one): offered by the refusal that needs them (`remedyFor`, which
 * carries the file there), never as the next step after a result — a file
 * this site just wrote opens. Until worker panels took hand-offs (WP-10)
 * nothing could carry a result to them, so the rule had nothing to do;
 * then Unlock PDF ranked into Merge PDF's four rows. `next-steps.test.ts`
 * holds this set equal to the remedy targets.
 */
export const FIX_ONLY: readonly string[] = ["unlock-pdf", "repair-pdf"];

/** Outputs nothing here should touch again, and the sentence that says why. */
export const NO_CONTINUE: Readonly<Record<string, string>> = {
  "protect-pdf":
    "This PDF is encrypted now, so the tools in your browser can't open it.",
  "pdf-to-pdfa":
    "Further edits would break the file's PDF/A conformance, so nothing is offered after this one.",
};

/**
 * What the format rule cannot see, because both tools take and make PDFs:
 * `[after, never]` — a step that undoes `after` (a merge split apart again,
 * a split merged back), or one `after` left nothing to work on (a flattened
 * form has no fields left to fill).
 */
const UNDONE_BY: ReadonlyArray<readonly [string, string]> = [
  ["merge-pdf", "split-pdf"],
  ["split-pdf", "merge-pdf"],
  ["flatten-pdf", "fill-forms"],
];

const formatsOf = (labels: readonly string[]): string[] =>
  labels.map((label) => normalizeFormatLabel(label));

/**
 * Runner kinds that WRITE nothing: the runner opens a file to look at it
 * (the PDF Viewer's `view`, Verify PDF Signatures' check), so its catalogue row lists no outputs, and the
 * format rule above would offer nothing after it. What such a tool hands
 * on is the file it opened, unchanged, so "Continue with" offers the tools
 * that take its INPUT — never an output it did not make.
 *
 * Keyed by kind, not slug: a second view tool inherits the rule, and a tool
 * that lists no outputs for any other reason (a worker that has not
 * shipped one) does not. `next-steps.test.ts` holds it, with a positive
 * control that the viewer's `next` does not resolve without it.
 */
export const WRITES_NOTHING_KINDS: ReadonlySet<RunnerKind> =
  new Set<RunnerKind>(["view", "verify-signatures"]);

/**
 * Does `tool` write nothing — hand on the file it opened, unchanged? The
 * ONE definition: the Continue plan (`handedOnFormats`), the hand-off's
 * origin and trail (`continueHandoff`) and the end-to-end loops
 * (e2e/continue-chain.spec.ts) all read it, so they cannot disagree about
 * which tools it is (review, 2026-11-10: the plan keyed on the runner
 * kind, the e2e on `outputs` being empty, and nothing tied the two).
 */
export function writesNothing(
  tool: Tool,
  kinds: ReadonlySet<RunnerKind> = WRITES_NOTHING_KINDS,
): boolean {
  const kind = getRunnerKind(tool.slug);
  return tool.outputs.length === 0 && kind !== undefined && kinds.has(kind);
}

/** The formats a finished run of `tool` hands to the next tool. */
export function handedOnFormats(
  tool: Tool,
  kinds: ReadonlySet<RunnerKind> = WRITES_NOTHING_KINDS,
): string[] {
  if (writesNothing(tool, kinds)) return formatsOf(tool.accept);
  return formatsOf(tool.outputs);
}

/**
 * How "Continue with" carries a file on from `tool` after the steps
 * `trail`: a tool's output is "your result" and the tool joins the job's
 * trail as a step done; a tool that writes nothing hands on the file it
 * opened ("opened"), and is no step of the job — the next page must not
 * say "Loaded your result from PDF Viewer" or mark the viewer "(done)"
 * (review, 2026-11-10, read on the target page).
 */
export function continueHandoff(
  tool: Tool,
  trail: readonly string[],
): {
  origin: Extract<HandoffOrigin, { kind: "result" | "opened" }>;
  trail: string[];
} {
  return writesNothing(tool)
    ? { origin: { kind: "opened", fromSlug: tool.slug }, trail: [...trail] }
    : {
        origin: { kind: "result", fromSlug: tool.slug },
        trail: [...trail, tool.slug],
      };
}

const takes = (target: Tool, format: string): boolean =>
  toolAcceptsFormat(target.accept, format as FileFormat);

/**
 * Is `candidate` the way back from `tool`? A converter's inverse takes what
 * the converter makes and makes what it took (PDF to JPG / JPG to PDF); a
 * tool that keeps its format (PDF in, PDF out) has no format inverse, only
 * the pairs in {@link UNDONE_BY}.
 */
export function isInverse(tool: Tool, candidate: Tool): boolean {
  if (
    UNDONE_BY.some(
      ([after, never]) => after === tool.slug && never === candidate.slug,
    )
  )
    return true;
  const accepted = formatsOf(tool.accept);
  const produced = formatsOf(tool.outputs);
  const converts = !accepted.some((f) => produced.includes(f));
  if (!converts) return false;
  return (
    produced.some((f) => takes(candidate, f)) &&
    formatsOf(candidate.outputs).some((f) => accepted.includes(f))
  );
}

/** Rules a test may swap, to prove an assertion sees the defect it is for. */
export interface ContinueRules {
  readonly inverse: (tool: Tool, candidate: Tool) => boolean;
  /** The kinds whose tools hand on their input ({@link WRITES_NOTHING_KINDS}). */
  readonly writesNothing?: ReadonlySet<RunnerKind>;
}
const RULES: ContinueRules = {
  inverse: isInverse,
  writesNothing: WRITES_NOTHING_KINDS,
};

/** Where a finished `tool`'s output can go next, from the whole catalogue. */
export function continueTargetsFor(
  tool: Tool,
  all: readonly Tool[],
  rules: ContinueRules = RULES,
): ContinuePlan {
  const none = NO_CONTINUE[tool.slug];
  if (none !== undefined) return { targets: [], none };

  const produced = handedOnFormats(tool, rules.writesNothing);
  const only = FINISHING_ONLY[tool.slug];
  const bySlug = new Map(all.map((t) => [t.slug, t]));
  const candidates = all.filter(
    (candidate) =>
      candidate.slug !== tool.slug &&
      !FIX_ONLY.includes(candidate.slug) &&
      handoffCapabilityFor(candidate.slug).supported &&
      produced.some((f) => takes(candidate, f)) &&
      !rules.inverse(tool, candidate) &&
      (only === undefined || only.includes(candidate.slug)),
  );
  const eligible = new Set(candidates.map((c) => c.slug));

  const order: string[] = [];
  for (const slug of [
    ...(only ?? []),
    ...(tool.next ?? []),
    ...(tool.related ?? []),
    ...PRIORITY,
    ...candidates.map((c) => c.slug),
  ])
    if (eligible.has(slug) && !order.includes(slug)) order.push(slug);

  return {
    targets: order
      .slice(0, CANDIDATES)
      .map((slug) => continueTarget(bySlug.get(slug)!)),
  };
}

/**
 * One tool as a Continue row. Exported for the one row the server cannot
 * plan: the tool a remedy's file is owed back to (`ContinueWith`). Call it
 * only for a tool a hand-off can reach.
 */
export function continueTarget(target: Tool): ContinueTarget {
  const mode = handoffCapabilityFor(target.slug).mode as ContinueTarget["mode"];
  const accepted = formatsOf(target.accept);
  return {
    slug: target.slug,
    name: target.name,
    processing: target.processing,
    mode,
    combines:
      mode === "collect" &&
      formatsOf(target.outputs).every((f) => accepted.includes(f)),
    ceilingBytes: toolFileCeilingBytes(target),
  };
}
