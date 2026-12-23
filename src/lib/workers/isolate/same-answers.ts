/**
 * An engine's answer in a form two runs can be compared in: its bytes opened
 * into their parts, since a ZIP also records when it was written. For the
 * tests and the in-image proof (`scripts/worker-isolation-proof.ts`).
 */
import { createHash } from "node:crypto";

export async function comparable(
  run: { ok: true; output: Uint8Array } | { ok: false },
): Promise<Record<string, unknown>> {
  if (!run.ok) return { ...run };
  const { output, ...rest } = run;
  // The size follows the parts, and the write time can move it by a few
  // bytes of deflate: it is compared to the bytes, not between the runs.
  const { meta, ...others } = rest as { meta?: Record<string, unknown> };
  return {
    ...others,
    meta: { ...meta, outputBytes: meta?.outputBytes === output.byteLength },
    parts: await parts(output),
  };
}

/** Each part's name and hash. Extract Tables' ZIP holds a workbook: a ZIP too. */
async function parts(
  zip: Uint8Array,
  under = "",
): Promise<Record<string, string>> {
  const JSZip = (await import("jszip")).default;
  const out: Record<string, string> = {};
  for (const file of Object.values((await JSZip.loadAsync(zip)).files)) {
    const bytes = await file.async("uint8array");
    const name = `${under}${file.name}`;
    if (bytes[0] === 0x50 && bytes[1] === 0x4b)
      Object.assign(out, await parts(bytes, `${name}/`));
    else out[name] = createHash("sha256").update(bytes).digest("hex");
  }
  return out;
}
