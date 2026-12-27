/**
 * A digest of what PDF to Word makes of each recording (`./flow-recordings`)
 * that has no right-to-left letter: its paragraphs with every box, and the
 * Word file's XML. `left-to-right-pins.json` holds the ones of 2026-12-27,
 * taken BEFORE the code learnt to read from right to left. Written by
 * `scripts/write-left-to-right-pins.ts`; run it only for a change that is
 * meant to move such pages, and say so in the commit.
 */
import { createHash } from "node:crypto";
import { flowRecordings, recordedWord } from "./flow-recordings";

export const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

export const RIGHT_TO_LEFT_LETTER =
  /(?=\p{L})[\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}]/u;

export async function leftToRightDigests(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const { name, xhtml } of await flowRecordings()) {
    if (RIGHT_TO_LEFT_LETTER.test(xhtml)) continue;
    const { flow, xml } = await recordedWord(xhtml);
    out[name] = `${digest(JSON.stringify(flow))} ${digest(xml)}`;
  }
  return out;
}
