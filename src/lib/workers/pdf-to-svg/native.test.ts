import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AttemptAbortedError } from "../attempt-abort";
import { SVG_LIMITS } from "./limits";
import {
  createSvgOpener,
  mutoolSvgArgs,
  pdfToSvgDeps,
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

  it("reads its settings", () => {
    expect(resolvePdfToSvgConfig({})).toEqual({
      enabled: true,
      binary: "mutool",
      overridden: false,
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
