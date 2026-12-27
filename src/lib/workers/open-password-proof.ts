/**
 * A locked PDF converted with its typed password at the deployment, judged on
 * the file a person downloads (audit wave 2: pdf-to-word#8,
 * pdf-to-powerpoint#7, extract-tables#6, 2026-12-23).
 *
 * The unit and chain tests play qpdf; this runs whatever registry it is
 * given, and `scripts/worker-open-password-proof.ts` gives it the image's own
 * (real qpdf, poppler, page reader and OCRmyPDF), with input encrypted by the
 * image's own qpdf. For each of the tools (PDF to SVG since 2026-12-27, with
 * its letters as text and without the scan, whose words are pixels):
 *
 *   - each accepted password (the open one and the owner one): every word of
 *     the page is in the downloaded file's parts, and the password is in
 *     neither the file nor the job record;
 *   - a wrong password: `pdf_wrong_password`, not retryable;
 *   - no password: `pdf_password_protected`, as before the feature;
 *   - the unlocked original with no password: the same words (control, so a
 *     missing word above is the password path's fault).
 */
import JSZip from "jszip";
import { OFFICE_EXPORT_ERROR_CODES } from "@/lib/jobs/office-export-results";
import {
  PDF_OPEN_PASSWORD_TOOLS,
  PDF_WRONG_PASSWORD_CODE,
} from "@/lib/jobs/pdf-open-password";
import { PDF_TO_SVG_TOOL } from "@/lib/jobs/pdf-to-svg-options";
import type { ProcessorRegistry } from "./processor/registry";
import type { ProcessorResult } from "./processor/types";

export interface OpenPasswordInput {
  readonly name: string;
  readonly locked: Uint8Array;
  readonly plain: Uint8Array;
  readonly openPassword: string;
  readonly ownerPassword: string;
  /** Words printed on the page, each of which the file must hold. */
  readonly words: readonly string[];
  /** Extra job options, for a scan's OCR first. */
  readonly options?: Record<string, unknown>;
}

/** The text of every XML and CSV part, or of an SVG; null when it is neither. */
async function packageText(bytes: Uint8Array): Promise<string | null> {
  const start = new TextDecoder().decode(bytes.subarray(0, 5));
  if (start === "<svg ")
    return new TextDecoder().decode(bytes).replace(/<[^>]*>/g, "");
  try {
    const zip = await JSZip.loadAsync(bytes);
    const names = Object.keys(zip.files).filter((n) => /\.(xml|csv)$/.test(n));
    if (names.length === 0) return null;
    const parts = names.map((n) => zip.file(n)!.async("string"));
    return (await Promise.all(parts)).join("\n");
  } catch {
    return null;
  }
}

/** Run every case; 0 when all hold, 1 otherwise. Prints no password. */
export async function runOpenPasswordProof(
  registry: Pick<ProcessorRegistry, "resolve">,
  inputs: readonly OpenPasswordInput[],
  log: (line: string) => void = console.log,
): Promise<number> {
  let failures = 0;
  let checks = 0;
  const check = (name: string, ok: boolean, detail: string) => {
    checks += 1;
    if (!ok) failures += 1;
    log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
  };
  for (const input of inputs)
    for (const tool of PDF_OPEN_PASSWORD_TOOLS) {
      if (tool === PDF_TO_SVG_TOOL && input.options) continue;
      const run = async (
        bytes: Uint8Array,
        password?: string,
      ): Promise<ProcessorResult | null> =>
        (await registry.resolve(tool)?.process({
          tool,
          options: {
            ...(tool === PDF_TO_SVG_TOOL ? { letters: "text" } : input.options),
            ...(password === undefined ? {} : { password }),
          },
          inputs: [
            {
              fileId: "proof",
              filename: "proof.pdf",
              contentType: "application/pdf",
              bytes,
            },
          ],
        })) ?? null;
      const holdsWords = async (
        label: string,
        result: ProcessorResult | null,
        password?: string,
      ) => {
        const name = `${input.name}, ${tool}, ${label}`;
        if (!result?.ok)
          return check(name, false, result ? result.error.code : "no tool");
        const text = await packageText(result.artifacts[0]!.bytes);
        const missing = input.words.filter((w) => !text?.includes(w));
        const { artifacts, ...rest } = result;
        const record = JSON.stringify([rest, artifacts.map((a) => a.filename)]);
        const leaked =
          password !== undefined &&
          (record.includes(password) || text?.includes(password) === true);
        check(
          name,
          missing.length === 0 && !leaked,
          leaked
            ? "the password is in the output"
            : missing.length > 0
              ? `missing ${missing.join(", ")}`
              : `${input.words.length} words, ${result.artifacts[0]!.bytes.length} bytes`,
        );
      };
      const refused = (
        label: string,
        result: ProcessorResult | null,
        code: string,
      ) =>
        check(
          `${input.name}, ${tool}, ${label}`,
          result?.ok === false &&
            result.error.code === code &&
            !result.error.retryable,
          result === null
            ? "no tool"
            : result.ok
              ? "delivered a file"
              : `${result.error.code}, retryable ${result.error.retryable}`,
        );
      await holdsWords("control, not locked", await run(input.plain));
      await holdsWords(
        "open password",
        await run(input.locked, input.openPassword),
        input.openPassword,
      );
      await holdsWords(
        "owner password",
        await run(input.locked, input.ownerPassword),
        input.ownerPassword,
      );
      refused(
        "wrong password",
        await run(input.locked, `${input.openPassword}x`),
        PDF_WRONG_PASSWORD_CODE,
      );
      refused(
        "no password",
        await run(input.locked),
        // With OCR first on, OCR PDF's own refusal of a locked file answers.
        input.options?.ocr
          ? "unprocessable_entity"
          : OFFICE_EXPORT_ERROR_CODES.passwordProtected,
      );
    }
  log(`${checks - failures}/${checks} checks passed`);
  return failures === 0 && checks > 0 ? 0 : 1;
}
