// @vitest-environment node
/**
 * The pictures of a PDF in print colours, from Ghostscript's copy to the
 * result. Ghostscript and poppler are played from what they did in the worker
 * image (`src/tests/fixtures/lost-pictures`).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import {
  leaveOutPictures,
  playedPoppler,
} from "@/tests/fixtures/lost-pictures/play";
import type { PopplerExec } from "../page-pictures/after-ghostscript";
import { createToScreenColours } from "./native";
import { lostPicturePdf } from "./proof-lost-pictures";

const pdf = await lostPicturePdf();
const ALL = [1, 2, 3];

function converter(poppler: PopplerExec, how: { repair?: boolean } = {}) {
  const seen = { args: [] as string[], input: new Uint8Array(), timeout: 0 };
  const convert = createToScreenColours("gs", {
    ghostscript: async (_command, args, options) => {
      seen.args = [...args];
      seen.input = new Uint8Array(readFileSync(args.at(-1)!));
      seen.timeout = options.timeout;
      const doc = await PDFDocument.load(seen.input);
      // With -dQUIET it would keep this to itself.
      const diagnostics = args.includes("-dQUIET") ? "" : leaveOutPictures(doc);
      writeFileSync(args.at(-2)!.split("=")[1]!, await doc.save());
      return { code: 0, timedOut: false, diagnostics };
    },
    readLetters: async () => null,
    poppler,
    ...(how.repair === false ? { repairPictures: async () => null } : {}),
  });
  return { seen, convert };
}
const said = async (...args: Parameters<typeof converter>) => {
  const { lost, unsure } = await converter(...args).convert(pdf, ALL, 60_000);
  return { lost, unsure };
};

describe("a picture Ghostscript leaves out", () => {
  it("has its page named; one that can be made readable is there", async () => {
    expect(await said(playedPoppler)).toEqual({ lost: [2], unsure: [] });
    // Control: the third is lost too when nothing makes it readable.
    expect(await said(playedPoppler, { repair: false })).toEqual({
      lost: [2, 3],
      unsure: [],
    });
  });

  it("is looked for in the PDF as it came, not in the one made readable", async () => {
    const originals = new Set<string>();
    const { seen, convert } = converter(async (command, args, options) => {
      if (!args.at(-1)!.endsWith("output.pdf"))
        originals.add(readFileSync(args.at(-1)!).toString("latin1"));
      return playedPoppler(command, args, options);
    });
    await convert(pdf, ALL, 60_000);
    expect([...originals]).toEqual([Buffer.from(pdf).toString("latin1")]);
    expect(Buffer.from(seen.input).equals(pdf)).toBe(false);
  });

  it("leaves the pages nobody could look at to be compared", async () => {
    expect(await said(() => Promise.reject(new Error("no poppler")))).toEqual({
      lost: [],
      unsure: ALL,
    });
  });

  it("is heard of, though it is in no list of the page's pictures", async () => {
    // A picture inside a pattern: only Ghostscript's words tell of it.
    const listless: PopplerExec = async (command, args, options) =>
      command === "pdfimages"
        ? { stdout: new Uint8Array() }
        : playedPoppler(command, args, options);
    expect(await said(listless)).toEqual({ lost: [2], unsure: [] });
  });

  it("takes its time out of the step's", async () => {
    let clock = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => clock);
    try {
      const times: number[] = [];
      await createToScreenColours("gs", {
        ghostscript: async (_command, args, options) => {
          times.push(options.timeout);
          clock += 20_000;
          const doc = await PDFDocument.load(readFileSync(args.at(-1)!));
          writeFileSync(args.at(-2)!.split("=")[1]!, await doc.save());
          return { code: 0, timedOut: false };
        },
        repairPictures: async (_pdf, { timeoutMs }) => {
          times.push(timeoutMs);
          clock += 10_000;
          return pdf.slice();
        },
        poppler: async (command, args, options) => {
          if (times.length === 2) times.push(options.timeout);
          clock += 1_000;
          return playedPoppler(command, args, options);
        },
        readLetters: async () => null,
      })(pdf, ALL, 60_000);
      // A quarter for the repair; the rest for Ghostscript; half of what is
      // then left for the look.
      expect(times).toEqual([15_000, 50_000, 15_000]);
    } finally {
      now.mockRestore();
    }
  });
});
