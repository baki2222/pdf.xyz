/**
 * How much work a function does, COUNTED: the same number on a busy machine as on
 * an idle one.
 *
 * Two counts are added up. V8's own block counts (the ones coverage tools read)
 * say how often each piece of OUR code ran. The built-in searches our code calls
 * are one step to that count however far they read, so while a function is being
 * measured the ones that can read a whole text are wrapped, and each adds the
 * number of characters or items it went over. A regular expression adds the
 * distance to the end of its match; what it retries inside is the other guard's
 * question (`./regex-meter`).
 */
import { Session, type Profiler } from "node:inspector";

type AnyFunction = (this: unknown, ...args: never[]) => unknown;

/** Methods that read on until they find something, and how far they read. */
const SEARCHES: ReadonlyArray<
  [
    holder: object,
    name: string,
    read: (self: never, args: never[], answer: never) => number,
  ]
> = [
  [
    String.prototype,
    "indexOf",
    (s: string, [, from]: [string, number?], at: number) =>
      (at < 0 ? s.length : at) - (from ?? 0),
  ],
  [
    String.prototype,
    "lastIndexOf",
    (s: string, [, from]: [string, number?], at: number) =>
      Math.min(from ?? s.length, s.length) - at,
  ],
  [String.prototype, "includes", (s: string) => s.length],
  [String.prototype, "replaceAll", (s: string) => s.length],
  [String.prototype, "split", (s: string) => s.length],
  [
    Uint8Array.prototype,
    "indexOf",
    (b: Uint8Array, [, from]: [number, number?], at: number) =>
      (at < 0 ? b.length : at) - (from ?? 0),
  ],
  [
    Buffer.prototype,
    "indexOf",
    (b: Uint8Array, [, from]: [unknown, number?], at: number) =>
      (at < 0 ? b.length : at) - (from ?? 0),
  ],
  [
    Buffer,
    "concat",
    (_: unknown, [parts]: [Uint8Array[]]) =>
      parts.reduce((n, part) => n + part.length, 0),
  ],
  [Array.prototype, "includes", (a: unknown[]) => a.length],
  // What is left moves up by one: in a long list, all of it each time.
  [Array.prototype, "shift", (a: unknown[]) => a.length],
  [
    Array.prototype,
    "indexOf",
    (a: unknown[], _: unknown, at: number) => (at < 0 ? a.length : at),
  ],
  [
    RegExp.prototype,
    "exec",
    (r: RegExp, [text]: [string], m: RegExpExecArray | null) =>
      m
        ? m[0].length + (r.global || r.sticky ? 0 : m.index)
        : r.sticky
          ? 1
          : String(text).length,
  ],
] as unknown as ReadonlyArray<
  [object, string, (self: never, args: never[], answer: never) => number]
>;

/** Runs `work` with the searches wrapped, and says how far they read. */
async function searched(work: () => unknown): Promise<number> {
  let read = 0;
  const undo = SEARCHES.map(([holder, name, distance]) => {
    const methods = holder as Record<string, AnyFunction>;
    const own = Object.getOwnPropertyDescriptor(holder, name);
    const real = methods[name]!;
    Object.defineProperty(holder, name, {
      configurable: true,
      writable: true,
      value: function (this: never, ...args: never[]) {
        const answer = real.apply(this, args) as never;
        const far = distance(this, args, answer);
        if (far > 0) read += far;
        return answer;
      },
    });
    return () => {
      if (own) Object.defineProperty(holder, name, own);
      else delete methods[name];
    };
  });
  try {
    await work();
  } finally {
    for (const put of undo) put();
  }
  return read;
}

export interface StepMeter {
  /** Forget what ran until now, such as the making of an input. */
  reset(): void;
  /** The steps `work` takes, and the files of ours it ran, since the last reading. */
  measure(work: () => unknown): Promise<{ steps: number; files: string[] }>;
  close(): void;
}

/** Start counting. One at a time in a process: the counters are V8's own. */
export function openStepMeter(): StepMeter {
  const session = new Session();
  session.connect();
  const post = <T>(method: string, params?: object): T => {
    let answer: T | undefined;
    // The inspector answers these before `post` returns.
    session.post(method, params, (error, result) => {
      if (error) throw error;
      answer = result as T;
    });
    return answer!;
  };
  post("Profiler.enable");
  post("Profiler.startPreciseCoverage", { callCount: true, detailed: true });
  /** The counts since the last take. */
  const take = () =>
    post<Profiler.TakePreciseCoverageReturnType>("Profiler.takePreciseCoverage")
      .result;
  return {
    reset: () => void take(),
    async measure(work) {
      const read = await searched(work);
      let steps = read;
      const files = new Set<string>();
      for (const script of take()) {
        const at = script.url.replace(/\\/g, "/").lastIndexOf("/src/lib/");
        if (at < 0) continue;
        for (const fn of script.functions)
          for (const range of fn.ranges) {
            steps += range.count;
            if (range.count > 0 && fn.functionName !== "")
              files.add(script.url.replace(/\\/g, "/").slice(at + 1));
          }
      }
      return { steps, files: [...files].map((f) => f.split("?")[0]!) };
    },
    close() {
      post("Profiler.stopPreciseCoverage");
      session.disconnect();
    },
  };
}
