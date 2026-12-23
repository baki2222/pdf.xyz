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

/**
 * A PDF in the same form: every object as written, every stream unpacked and
 * hashed. What is made anew each time is put aside: a date, the random number
 * pdf-lib ends a font's resource name with, and the id Ghostscript gives a
 * file it writes.
 */
export async function comparablePdf(
  bytes: Uint8Array,
): Promise<Record<string, string>> {
  const { PDFDocument, PDFRawStream, decodePDFRawStream } =
    await import("pdf-lib");
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const settle = (text: string) =>
    text
      .replace(/\(D:\d{14}[Z\d'+-]*\)/g, "(date)")
      .replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:Z|[+-]\d\d:\d\d)?/g, "date")
      .replace(/uuid:[\da-f-]{36}/gi, "uuid")
      .replace(/<FEFF0044003A(?:003\d){14}005A>/gi, "(date)")
      .replace(/(\/?[A-Za-z][\w+-]*?)-\d{5,}\b/g, "$1-n");
  const out: Record<string, string> = {
    trailer: settle(
      Object.entries(doc.context.trailerInfo)
        .map(([key, value]) => `${key} ${key === "ID" ? "id" : String(value)}`)
        .join("\n"),
    ),
  };
  for (const [ref, object] of doc.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFRawStream)) {
      out[ref.toString()] = settle(object.toString());
      continue;
    }
    let content: Uint8Array;
    try {
      content = decodePDFRawStream(object).decode();
    } catch {
      content = object.contents;
    }
    const latin1 = settle(Buffer.from(content).toString("latin1"));
    out[ref.toString()] =
      `${settle(object.dict.toString().replace(/\/Length \d+/, ""))} ${createHash("sha256").update(latin1).digest("hex")}`;
  }
  return out;
}
