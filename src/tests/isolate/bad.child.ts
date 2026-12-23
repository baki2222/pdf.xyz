/**
 * Test entry: a child whose ENGINE misbehaves on purpose. The runner, the
 * leash, the protocol and the limits around it are the real ones; only the
 * task is a stand-in. What it does is chosen by the bytes it is handed, as a
 * hostile file would choose: the text after the last "JOB:", so a real PDF
 * can carry it past the executor's own checks.
 */
import { spawn } from "node:child_process";
import { symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { serveIsolatedJob } from "@/lib/workers/isolate/child-main";
import type { TaskResult } from "@/lib/workers/isolate/child-main";
import { runPdfOfficeExport } from "@/lib/workers/pdf-office-export/engine";
import { OUTPUT_FILE } from "@/lib/workers/isolate/protocol";

const spin = (): never => {
  for (;;);
};

async function act(bytes: Uint8Array, dir: string): Promise<TaskResult> {
  const said = new TextDecoder().decode(bytes).split("JOB:").at(-1)!;
  const [what, note] = said.split("|");
  if (note) writeFileSync(note, String(process.pid));
  switch (what) {
    case "spin":
      return spin();
    case "heap": {
      const kept: unknown[] = [];
      for (;;) kept.push(new Array(10_000).fill(0).map((_, i) => ({ i })));
    }
    case "off-heap": {
      // Filled, or the pages are never resident. It stops at 1 GB and waits
      // there: only the parent ends it.
      const kept: Buffer[] = [];
      while (kept.length < 128)
        kept.push(Buffer.alloc(8 * 1024 * 1024, kept.length + 1));
      setInterval(() => kept.length, 60_000);
      return new Promise(() => {});
    }
    case "abort":
      return process.abort();
    case "exit":
      return process.exit(1);
    case "throw":
      throw new Error("a word from the document");
    case "grandchild-spin":
    case "grandchild-exit":
    case "grandchild-ok": {
      const helper = spawn(
        process.execPath,
        ["-e", "setInterval(() => {}, 1000)"],
        { stdio: "ignore" },
      );
      writeFileSync(`${note}.helper`, String(helper.pid));
      if (what === "grandchild-spin") return spin();
      if (what === "grandchild-exit") process.exit(1);
      return { value: "ok" };
    }
    case "link": {
      writeFileSync(path.join(dir, "elsewhere"), new Uint8Array(100));
      symlinkSync("elsewhere", path.join(dir, OUTPUT_FILE));
      return { value: "ok", output: new Uint8Array(100) };
    }
    case "long-line":
      return { value: "x".repeat(5 * 1024 * 1024) };
    case "sheet": {
      // The real engine, on words of its own: no pdftotext is needed.
      const text = "Lamp    14";
      const characterCount = text.length;
      const run = await runPdfOfficeExport("pdf-to-excel", bytes, {
        extract: async () => ({
          pageCount: 1,
          pages: [{ pageNumber: 1, text, characterCount }],
          text,
          characterCount,
          hasText: true,
        }),
      });
      if (!run.ok) return { value: run };
      const { output, ...value } = run;
      return { value, output };
    }
    case "bytes":
      return { value: "ok", output: new Uint8Array(100) };
    default:
      return { value: { pid: process.pid, tmp: process.env.TMPDIR } };
  }
}

void serveIsolatedJob({
  "count-pages": (input, _args, dir) => act(input(), dir),
  "office-export": (input, _args, dir) => act(input(), dir),
  "table-extract": (input, _args, dir) => act(input(), dir),
  "strip-invisible-text": (input, _args, dir) => act(input(), dir),
  "opens-without-password": (input, _args, dir) => act(input(), dir),
});
