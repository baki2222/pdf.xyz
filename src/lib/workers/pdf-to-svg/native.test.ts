import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { GhostscriptExec } from "../pdf-archive/native";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AttemptAbortedError } from "../attempt-abort";
import { SVG_LIMITS } from "./limits";
import {
  createSvgOpener,
  createToScreenColours,
  isWhitePgm,
  mutoolLookArgs,
  mutoolSvgArgs,
  pdfToSvgDeps,
  screenColourArgs,
  type SvgExec,
} from "./native";
import { resolvePdfToSvgConfig } from "./native-config";

const PDF = new TextEncoder().encode("%PDF-1.7 not read here");
const SVG = "<svg>\n</svg>\n";

/** Stands for mutool: `pages` are written, then it ends as told. */
function mutool(
  pages: readonly string[],
  ends: (signal: AbortSignal) => Promise<void> = async () => {},
) {
  const calls: { command: string; args: string[]; timeout: number }[] = [];
  let home = "";
  const exec: SvgExec = async (command, args, { cwd, timeout, signal }) => {
    calls.push({ command, args: [...args], timeout });
    home = cwd;
    expect(readFileSync(path.join(cwd, "input.pdf"))).toEqual(Buffer.from(PDF));
    pages.forEach((text, n) =>
      writeFileSync(path.join(cwd, `page-${n + 1}.svg`), text),
    );
    await ends(signal);
  };
  return { exec, calls, home: () => home };
}

const drawn = async (
  tool: ReturnType<typeof mutool>,
  pages: number[],
  limits: Partial<typeof SVG_LIMITS> = {},
  signal?: AbortSignal,
) => {
  const source = await createSvgOpener("mutool", {
    exec: tool.exec,
    watchMs: 1,
  })(PDF, "shapes", { ...SVG_LIMITS, ...limits }, signal);
  try {
    return await source.draw(pages, 1234);
  } finally {
    await source.close();
    if (tool.home()) expect(existsSync(tool.home())).toBe(false);
  }
};
const rejected = (error: object) => () =>
  Promise.reject(Object.assign(new Error("x"), error));

describe("the command", () => {
  it("names the pages and the letters, and nothing of the visitor's", async () => {
    expect(mutoolSvgArgs("shapes", [2, 3, 11])).toEqual(
      "convert -F svg -O text=path -o page-%d.svg input.pdf 2,3,11".split(" "),
    );
    expect(mutoolSvgArgs("text", [1])[4]).toBe("text=text");
    const tool = mutool([SVG]);
    await drawn(tool, [1]);
    expect(tool.calls).toEqual([
      { command: "mutool", args: mutoolSvgArgs("shapes", [1]), timeout: 1234 },
    ]);
  });
});

it("draws the other kind of letters when asked", async () => {
  const tool = mutool([SVG]);
  const source = await createSvgOpener("mutool", { exec: tool.exec })(
    PDF,
    "text",
    SVG_LIMITS,
  );
  try {
    await source.draw([1], 9);
    await source.draw([1], 9, "shapes");
  } finally {
    await source.close();
  }
  expect(tool.calls.map(({ args }) => args[4])).toEqual([
    "text=text",
    "text=path",
  ]);
});

describe("what it drew", () => {
  it("is every whole page, in order", async () => {
    expect(await drawn(mutool([SVG, SVG]), [4, 9])).toEqual({
      pages: [SVG, SVG],
      end: "done",
    });
  });

  it("ends at the first page that is not whole", async () => {
    const half = "<svg>\n<path";
    expect(
      await drawn(mutool([SVG, half, SVG], rejected({ code: 1 })), [1, 2, 3]),
    ).toEqual({ pages: [SVG], end: "failed" });
    expect(await drawn(mutool([""], rejected({ code: 1 })), [1])).toEqual({
      pages: [],
      end: "failed",
    });
  });

  it("does not read a page over the limit", async () => {
    expect(
      await drawn(mutool([SVG, `${" ".repeat(50)}${SVG}`, SVG]), [1, 2, 3], {
        pageBytes: 20,
      }),
    ).toEqual({ pages: [SVG, null, SVG], end: "done" });
  });
});

describe("whether a page shows anything", () => {
  const pgm = (grey: number[], size = "2 2", head = "") =>
    Buffer.concat([
      Buffer.from(`P5\n${head}${size}\n255\n`),
      Uint8Array.from(grey),
    ]);
  const WHITE = pgm([255, 255, 255, 255]);

  it("is read from a grey picture of it that is whole", () => {
    expect(isWhitePgm(WHITE)).toBe(true);
    expect(isWhitePgm(pgm([255, 255, 255, 255], "2 2", "# a note\n"))).toBe(
      true,
    );
    expect(isWhitePgm(pgm([255, 255, 254, 255]))).toBe(false);
    // Cut short, too long, of no size, and no picture.
    expect(isWhitePgm(pgm([255, 255, 255]))).toBe(false);
    expect(isWhitePgm(pgm([255, 255, 255, 255, 255]))).toBe(false);
    expect(isWhitePgm(pgm([], "0 2"))).toBe(false);
    expect(isWhitePgm(Buffer.from("no picture"))).toBe(false);
  });

  it("is asked of the PDF as it came, page by page", async () => {
    const original = new TextEncoder().encode("%PDF-1.7 before any change");
    const calls: unknown[] = [];
    const source = await createSvgOpener("mutool", {
      exec: async (command, args, { cwd, timeout }) => {
        calls.push([command, args, timeout]);
        expect(readFileSync(path.join(cwd, "original.pdf"))).toEqual(
          Buffer.from(original),
        );
        writeFileSync(path.join(cwd, "look-2.pgm"), WHITE);
        writeFileSync(path.join(cwd, "look-5.pgm"), pgm([0, 255, 255, 255]));
        // Page 7 did not come, and mutool ends with an error.
        throw Object.assign(new Error("x"), { code: 1 });
      },
    })(PDF, "shapes", SVG_LIMITS);
    try {
      expect(await source.blank(original, [2, 5, 7], 99.5)).toEqual([2]);
      expect(calls).toEqual([["mutool", mutoolLookArgs([2, 5, 7]), 100]]);
      expect(await source.blank(original, [2], 0)).toEqual([]);
      expect(calls).toHaveLength(1);
    } finally {
      await source.close();
    }
    expect(mutoolLookArgs([2, 5]).join(" ")).toBe(
      "draw -q -F pgm -w 1000 -h 1000 -o look-%d.pgm original.pdf 2,5",
    );
  });
});

describe("how it ended", () => {
  it("tells our clock from its own fault", async () => {
    const timeout = rejected({ killed: true, code: null, signal: "SIGTERM" });
    expect((await drawn(mutool([SVG], timeout), [1, 2])).end).toBe("timeout");
  });

  it("is stopped when it fills the disk", async () => {
    const tool = mutool(
      [SVG, "x".repeat(5000)],
      (signal) =>
        new Promise((_, reject) =>
          signal.addEventListener("abort", () =>
            reject(Object.assign(new Error("x"), { name: "AbortError" })),
          ),
        ),
    );
    expect(await drawn(tool, [1, 2, 3], { runBytes: 1000 })).toEqual({
      pages: [SVG],
      end: "full",
    });
  });

  it("passes on an attempt that lost its job, and a missing mutool", async () => {
    const stop = new AbortController();
    const tool = mutool([SVG], async () => {
      stop.abort();
      throw Object.assign(new Error("x"), { name: "AbortError" });
    });
    await expect(drawn(tool, [1], {}, stop.signal)).rejects.toBeInstanceOf(
      AttemptAbortedError,
    );
    await expect(
      drawn(mutool([], rejected({ code: "ENOENT" })), [1]),
    ).rejects.toThrow();
  });
});

describe("Ghostscript, for print colours", () => {
  const MADE = new TextEncoder().encode("%PDF-1.7 in screen colours");
  type Ends = (signal: AbortSignal) => ReturnType<GhostscriptExec>;
  function ghostscript(made: Uint8Array | null, ends?: Ends) {
    const calls: { command: string; args: string[]; timeout: number }[] = [];
    const exec: GhostscriptExec = async (command, args, options) => {
      calls.push({ command, args: [...args], timeout: options.timeout });
      const [input, output] = [args.at(-1)!, args.at(-2)!.split("=")[1]!];
      expect(readFileSync(input)).toEqual(Buffer.from(PDF));
      if (made) writeFileSync(output, made);
      return ends ? ends(options.signal!) : { code: 0, timedOut: false };
    };
    const convert = (signal?: AbortSignal, most?: number) =>
      createToScreenColours("gs", { ghostscript: exec, watchMs: 1 }, most)(
        PDF,
        [1],
        1234.5,
        signal,
      );
    const gone = () =>
      calls.length === 1 && !existsSync(path.dirname(calls[0]!.args.at(-1)!));
    return { calls, convert, gone };
  }

  it("is asked for screen colours, in its safe mode, and leaves no file", async () => {
    const gs = ghostscript(MADE);
    expect(await gs.convert()).toEqual({ pdf: MADE, lost: [], unsure: [] });
    const [{ command, args, timeout }] = gs.calls as [(typeof gs.calls)[0]];
    expect([command, timeout]).toEqual(["gs", 1235]);
    expect(args).toEqual(
      screenColourArgs(args.at(-1)!, args.at(-2)!.split("=")[1]!),
    );
    for (const needed of [
      "-dSAFER",
      "-dBATCH",
      "-dNOPAUSE",
      "-dPrinted=false",
      "-dAutoRotatePages=/None",
      "-sColorConversionStrategy=RGB",
      "-dColorImageFilter=/FlateEncode",
    ])
      expect(args).toContain(needed);
    expect(gs.gone()).toBe(true);
  });

  it.each<[string, Uint8Array | null, Ends | undefined]>([
    ["an error", MADE, async () => ({ code: 1, timedOut: false })],
    ["its time", MADE, async () => ({ code: -1, timedOut: true })],
    [
      "no start",
      null,
      async () => ({ code: -1, timedOut: false, spawnError: "ENOENT" }),
    ],
    [
      "a white page for a file it cannot read",
      MADE,
      async () => ({
        code: 0,
        timedOut: false,
        diagnostics: "No pages will be processed (FirstPage > LastPage).",
      }),
    ],
    ["no file", null, undefined],
  ])("hands nothing on after %s", async (_, made, ends) => {
    const gs = ghostscript(made, ends);
    await expect(gs.convert()).rejects.toThrow();
    expect(gs.gone()).toBe(true);
  });

  const untilStopped: Ends = (signal) =>
    new Promise((_, reject) =>
      signal.addEventListener("abort", () => reject(new AttemptAbortedError())),
    );

  it("is stopped when it fills the disk, which is no lost attempt", async () => {
    const gs = ghostscript(MADE, untilStopped);
    const error = await gs.convert(undefined, 5).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(AttemptAbortedError);
    expect(gs.gone()).toBe(true);
    await expect(ghostscript(MADE).convert(undefined, 5)).rejects.toThrow();
  });

  it("passes on an attempt that lost its job", async () => {
    const stop = new AbortController();
    const gs = ghostscript(MADE, (signal) => {
      const ended = untilStopped(signal);
      stop.abort();
      return ended;
    });
    await expect(gs.convert(stop.signal)).rejects.toBeInstanceOf(
      AttemptAbortedError,
    );
    expect(gs.gone()).toBe(true);
  });
});

describe("whether there is one", () => {
  const has = (env: Record<string, string>, there = true) =>
    pdfToSvgDeps(env, { resolveOnPath: () => there, fileExists: () => there })
      .open !== undefined;

  it("follows the image and the switch", () => {
    expect(has({})).toBe(true);
    expect(has({}, false)).toBe(false);
    expect(has({ PDFXYZ_PDF_TO_SVG: "off" })).toBe(false);
    expect(has({ PDFXYZ_PDF_TO_SVG_MUTOOL_BIN: "/opt/mutool" }, false)).toBe(
      false,
    );
  });

  it("draws without Ghostscript, and uses the one it is told", () => {
    const deps = (env: Record<string, string>, names: string[]) => {
      const there = (binary: string) => names.includes(binary);
      const { open, toScreenColours } = pdfToSvgDeps(env, {
        resolveOnPath: there,
        fileExists: there,
      });
      return [open !== undefined, toScreenColours !== undefined];
    };
    expect(deps({}, ["mutool", "gs"])).toEqual([true, true]);
    expect(deps({}, ["mutool"])).toEqual([true, false]);
    expect(deps({}, ["gs"])).toEqual([false, false]);
    const env = { PDFXYZ_GHOSTSCRIPT_BIN: "/opt/gs" };
    expect(deps(env, ["mutool", "/opt/gs"])).toEqual([true, true]);
    expect(deps(env, ["mutool", "gs"])).toEqual([true, false]);
  });

  it("reads its settings", () => {
    expect(resolvePdfToSvgConfig({})).toEqual({
      enabled: true,
      binary: "mutool",
      overridden: false,
      ghostscript: "gs",
      maxInputBytes: 100 * 1024 * 1024,
    });
    expect(
      resolvePdfToSvgConfig({
        PDFXYZ_PDF_TO_SVG_MUTOOL_BIN: "/opt/mutool",
        PDFXYZ_PDF_TO_SVG_MAX_INPUT_BYTES: "5",
      }),
    ).toMatchObject({
      binary: "/opt/mutool",
      overridden: true,
      maxInputBytes: 5,
    });
  });
});
