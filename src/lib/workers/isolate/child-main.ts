/**
 * The body of the process that reads ONE visitor's PDF and is then thrown
 * away. The parent is `./runner`; the production tasks are `./child-entry`.
 *
 * Its one duty besides the task is to not outlive its parent. File
 * descriptor 0 is a pipe on which the parent writes one line, the job's
 * folder, before it makes one: when the parent dies, however it dies, the
 * pipe ends. A tiny worker thread watches it, because this process's own
 * thread may be in a loop that never yields, and answers by removing the
 * folder and killing the whole process group, so pdftotext and qpdf go too. A
 * process still loading when the parent dies finds both in the pipe later.
 */
import { writeFileSync, readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { Worker } from "node:worker_threads";
import {
  inputFile,
  OUTPUT_FILE,
  PROTOCOL_VERSION,
  type IsolatedRequest,
  type IsolatedTask,
  type JobLine,
} from "./protocol";

/** What a task gives back: the engine's result, and its bytes apart. */
export interface TaskResult {
  value: unknown;
  output?: Uint8Array;
}

export type IsolatedTasks = {
  [T in IsolatedTask]?: (
    /** Read on demand: a probe has no input file, a join has many. */
    input: (n?: number) => Uint8Array,
    args: Extract<IsolatedRequest, { task: T }>["args"],
    dir: string,
  ) => Promise<TaskResult>;
};

/**
 * The watcher, as source: a worker thread cannot be handed a function, and a
 * file of its own would have to go through the TypeScript loader. It wraps
 * descriptor 0 in a socket; a blocking read would hang this process's exit.
 */
const LEASH = `
const fs = require("node:fs");
let text = "";
const end = () => {
  const [dir, whole] = text.split("\\n");
  try {
    if (whole !== undefined)
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  } catch {}
  try { process.kill(-process.pid, "SIGKILL"); } catch {}
  process.kill(process.pid, "SIGKILL");
};
const pipe = new (require("node:net").Socket)({ fd: 0, readable: true, writable: false });
pipe.on("end", end); pipe.on("close", end); pipe.on("error", end);
pipe.setEncoding("utf8");
pipe.on("data", (chunk) => { text += chunk; });
`;

async function startLeash(): Promise<void> {
  const leash = new Worker(LEASH, { eval: true, execArgv: [], env: {} });
  await new Promise<void>((resolve, reject) => {
    leash.once("online", resolve);
    leash.once("error", reject);
  });
  // Only AFTER it is online. Unreferenced any earlier, nothing else keeps
  // this process alive yet and it exits 0 having said nothing.
  leash.unref();
}

/** Linux's own answers for this process; anywhere else, nothing happens. */
function setForThisProcess(name: string, value: string): void {
  try {
    writeFileSync(`/proc/self/${name}`, value);
  } catch {
    // No /proc, or not ours to set. Neither is a limit we rely on.
  }
}

export async function serveIsolatedJob(
  tasks: IsolatedTasks,
  options: { preload?: () => Promise<void> } = {},
): Promise<void> {
  // Only the parent, or the leash, ends this process. With both pipes ended
  // by a dead parent nothing else would keep it here, and it would exit in
  // the middle of the leash's removing.
  setInterval(() => {}, 2 ** 30);
  // If the host runs out of memory, the kernel takes this process, not the
  // daemon; and a crash here writes no page of a visitor's file to a dump.
  setForThisProcess("oom_score_adj", "1000");
  setForThisProcess("coredump_filter", "0");
  // Side by side: the leash starts on a thread of its own. Nothing is said to
  // the parent before both are done, so no job runs without the leash.
  await Promise.all([startLeash(), options.preload?.()]);

  // A socket, not `fs.createReadStream`: that never delivered on this pipe.
  const channel = new net.Socket({ fd: 3, readable: true, writable: true });
  const send = (line: Record<string, unknown>) =>
    new Promise<void>((resolve) =>
      channel.write(
        `${JSON.stringify({ v: PROTOCOL_VERSION, ...line })}\n`,
        () => resolve(),
      ),
    );
  const received = firstLine(channel);
  await send({ type: "ready" });
  const job = JSON.parse(await received) as JobLine;
  // pdftotext's and qpdf's own temp folders go inside the job's, which the
  // parent removes even after a kill. The loader has fixed its cache path.
  for (const name of ["TMPDIR", "TEMP", "TMP"]) process.env[name] = job.dir;

  let answer: Record<string, unknown>;
  try {
    const task = tasks[job.task] as
      | ((
          input: (n?: number) => Uint8Array,
          args: unknown,
          dir: string,
        ) => Promise<TaskResult>)
      | undefined;
    if (!task) throw new Error("no such task");
    const { value, output } = await task(
      (n = 0) => new Uint8Array(readFileSync(path.join(job.dir, inputFile(n)))),
      job.args,
      job.dir,
    );
    if (output) writeFileSync(path.join(job.dir, OUTPUT_FILE), output);
    answer = {
      type: "result",
      value,
      outputBytes: output ? output.byteLength : null,
    };
  } catch {
    // Without its message: it can quote the document.
    answer = { type: "threw" };
  }
  await send(answer);
  // It stays, to collect what it started when the parent ends it
  // (`retire` in `./runner`).
}

function firstLine(channel: net.Socket): Promise<string> {
  return new Promise((resolve) => {
    let text = "";
    channel.setEncoding("utf8");
    channel.on("data", (chunk: string) => {
      text += chunk;
      const end = text.indexOf("\n");
      if (end >= 0) resolve(text.slice(0, end));
    });
    // An end is the parent's death, which is the leash's to answer.
    channel.on("error", () => {});
  });
}
