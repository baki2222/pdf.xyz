/**
 * What the worker daemon and the process that reads a visitor's PDF say to
 * each other (`./runner`, `./child-main`): one JSON line each way on file
 * descriptor 3, and the bytes as two files in the attempt's private folder.
 *
 * WHAT CANNOT BE SAID, on purpose: there is no field for a password, a
 * filename or the job's option bag. None of the four tools that run here
 * takes a password, and a type that cannot carry one cannot leak one. A
 * throw is reported without its message, which could quote the document.
 *
 * The parent treats every line as untrusted: a child that is misbehaving is
 * exactly the one whose words matter.
 */
import type { PdfOfficeExportTool } from "../pdf-office-export/engine";

export const PROTOCOL_VERSION = 1;

/** The two files of a job, inside the folder the parent made for it. */
export const INPUT_FILE = "input.pdf";
export const OUTPUT_FILE = "output.bin";

/** Everything the child can be asked to do. */
export type IsolatedRequest =
  | {
      task: "office-export";
      args: { tool: PdfOfficeExportTool; sheetPerPage: boolean };
    }
  | { task: "table-extract"; args: { combine: boolean } }
  /** OCR's Redo pre-pass (`../strip-invisible-text`). */
  | { task: "strip-invisible-text"; args: Record<string, never> }
  | { task: "count-pages"; args: { maxBytes: number } }
  | { task: "opens-without-password"; args: Record<string, never> }
  /** The start-up proof: a loop that never yields. */
  | { task: "probe-spin"; args: Record<string, never> }
  /** The start-up proof: the child's pid and the NAMES in its environment. */
  | { task: "probe-env"; args: Record<string, never> };

export type IsolatedTask = IsolatedRequest["task"];

/** The one line the parent sends. */
export type JobLine = IsolatedRequest & {
  v: typeof PROTOCOL_VERSION;
  dir: string;
};

/** What the child may send back, parsed. */
export type ChildLine =
  | { type: "ready" }
  | { type: "result"; value: unknown; outputBytes: number | null }
  | { type: "threw" };

/** One line from the child, or null when it is not one a child may send. */
export function parseChildLine(line: string): ChildLine | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const { v, type, value, outputBytes } = parsed as Record<string, unknown>;
  if (v !== PROTOCOL_VERSION) return null;
  if (type === "ready" || type === "threw") return { type };
  if (type !== "result") return null;
  if (outputBytes === null) return { type, value, outputBytes };
  return typeof outputBytes === "number" &&
    Number.isSafeInteger(outputBytes) &&
    outputBytes >= 0
    ? { type, value, outputBytes }
    : null;
}
