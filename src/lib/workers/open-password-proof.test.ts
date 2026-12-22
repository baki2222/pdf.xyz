// @vitest-environment node
/**
 * The JUDGE of the in-image proof (`./open-password-proof`), run over played
 * registries: green on a registry that behaves like the feature, and red on
 * each wrong one it exists for. The engines run only in the image
 * (`pnpm worker:open-password-proof`, container.yml).
 */
import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { PDF_WRONG_PASSWORD_CODE } from "@/lib/jobs/pdf-open-password";
import { runOpenPasswordProof } from "./open-password-proof";
import type { Processor, ProcessorResult } from "./processor/types";

const LOCKED = new Uint8Array([1]);
const PLAIN = new Uint8Array([2]);
const INPUT = {
  name: "played",
  locked: LOCKED,
  plain: PLAIN,
  openPassword: "open-value",
  ownerPassword: "owner-value",
  words: ["Autumn", "4120"],
};

async function file(text: string): Promise<ProcessorResult> {
  const zip = new JSZip();
  zip.file("a.xml", text);
  return {
    ok: true,
    artifacts: [
      {
        filename: "proof.docx",
        contentType: "application/zip",
        bytes: await zip.generateAsync({ type: "uint8array" }),
      },
    ],
  };
}
const refuse = (code: string, retryable = false): ProcessorResult => ({
  ok: false,
  error: { code, message: "no", retryable },
});

type Job = Parameters<Processor["process"]>[0];
const feature = async (job: Job): Promise<ProcessorResult> => {
  const pw = job.options.password;
  if (job.inputs[0]!.bytes === PLAIN) return file("Autumn 4120");
  if (pw === undefined) return refuse("pdf_password_protected");
  return pw === "open-value" || pw === "owner-value"
    ? file("Autumn 4120")
    : refuse(PDF_WRONG_PASSWORD_CODE);
};
const judge = (process: (job: Job) => Promise<ProcessorResult>) =>
  runOpenPasswordProof(
    { resolve: () => ({ process }) as unknown as Processor },
    [INPUT],
    () => {},
  );

describe("runOpenPasswordProof", () => {
  it("passes on the feature", async () => {
    expect(await judge(feature)).toBe(0);
  });

  it.each<[string, (job: Job) => Promise<ProcessorResult>]>([
    [
      "ignores the password (an older image)",
      async (job) => feature({ ...job, options: {} }),
    ],
    [
      "delivers a file with no words",
      async (job) =>
        job.options.password === "open-value" ? file("") : feature(job),
    ],
    [
      "writes the password into the file",
      async (job) =>
        job.options.password === "open-value"
          ? file("Autumn 4120 open-value")
          : feature(job),
    ],
    [
      "opens it for any password",
      async (job) =>
        job.options.password ? file("Autumn 4120") : feature(job),
    ],
    [
      "makes a wrong password retryable",
      async (job) => {
        const r = await feature(job);
        return !r.ok && r.error.code === PDF_WRONG_PASSWORD_CODE
          ? refuse(PDF_WRONG_PASSWORD_CODE, true)
          : r;
      },
    ],
    [
      "opens it with no password",
      async (job) =>
        job.options.password === undefined ? file("Autumn 4120") : feature(job),
    ],
  ])("fails a registry that %s", async (_name, process) => {
    expect(await judge(process)).toBe(1);
  });

  it("fails when there is nothing to check", async () => {
    expect(
      await runOpenPasswordProof({ resolve: () => undefined }, [], () => {}),
    ).toBe(1);
  });
});
