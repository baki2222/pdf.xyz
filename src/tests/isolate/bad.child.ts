/**
 * Test entry: a child whose ENGINE misbehaves on purpose. The runner, the
 * leash, the protocol and the limits around it are the real ones; only the
 * task is a stand-in. What it does is chosen by the bytes it is handed, as a
 * hostile file would choose: the text after the last "JOB:", so a real PDF
 * can carry it past the executor's own checks.
 */
import { spawn, spawnSync } from "node:child_process";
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
    case "helper-seen": {
      // Its end is written down by the child, which has to be there to see it.
      const helper = spawn("sleep", ["60"], { stdio: "ignore" });
      helper.on("exit", () => writeFileSync(`${note}.seen`, "1"));
      return { value: "ok" };
    }
    case "helper-off-heap": {
      // 640 MB, filled, in a process of the child's own.
      const fill =
        "const k=[];while(k.length<80)k.push(Buffer.alloc(8388608,k.length+1));setInterval(()=>k.length,1000)";
      spawn(process.execPath, ["-e", fill], { stdio: "ignore" });
      return new Promise(() => setInterval(() => {}, 60_000));
    }
    case "escaped":
      // Out of the group, its parent gone, and holding this one's stderr.
      spawnSync(
        "sh",
        [
          "-c",
          `setsid sh -c 'echo $$ > "${note}.helper"; exec sleep 12' & sleep 0.5`,
        ],
        { stdio: ["ignore", "ignore", "inherit"] },
      );
      return { value: "ok" };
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
    case "bytes-slow": {
      // An answer, and 200 MB written on the way to it.
      return { value: "ok", output: new Uint8Array(200 * 1024 * 1024).fill(7) };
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
  "picture-under-words": (input, _args, dir) => act(input(), dir),
  "opens-without-password": (input, _args, dir) => act(input(), dir),
  "read-encryption": (input, _args, dir) => act(input(), dir),
  "lossless-repack": (input, _args, dir) => act(input(), dir),
  "compress-check": (input, _args, dir) => act(input(), dir),
  "signature-inspect": (input, _args, dir) => act(input(), dir),
  "signature-place": (input, _args, dir) => act(input(), dir),
  "pdfa-read-info": (input, _args, dir) => act(input(), dir),
  "pdfa-write-info": (input, _args, dir) => act(input(), dir),
  "pdfa-markers": (input, _args, dir) => act(input(), dir),
  "epub-join": (input, _args, dir) => act(input(), dir),
  "svg-join": (input, _args, dir) => act(input(), dir),
  "translate-stamp": (input, _args, dir) => act(input(), dir),
  "restore-letters": (input, _args, dir) => act(input(), dir),
  "repair-pictures": (input, _args, dir) => act(input(), dir),
});
