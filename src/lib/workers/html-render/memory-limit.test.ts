// @vitest-environment node
/**
 * One visitor's page may not take the memory every other visitor's job needs:
 * what each tool that prints with Chromium does when its browser holds more
 * than one job may have.
 *
 * Every reading here is played (`seams.memoryOf`), and every case goes the
 * whole way: queue, executor, processor, engine, `withBrowser`. A job whose
 * failure is not final is back in the queue after the first attempt
 * (`queued`), so "refused once" is read from how the job stands.
 */
import JSZip from "jszip";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_RETENTION } from "@/lib/jobs";
import { RATE_LIMIT_ENV } from "@/lib/ratelimit";
import {
  peekAiSpendCeiling,
  resetRateLimitGuardForTests,
} from "@/lib/ratelimit/guard";
import { epub2Book } from "@/tests/epub-fixtures";
import type { AiProvider } from "../ai/provider";
import { nativeEpubRenderDeps } from "../epub/native";
import { createLocalDevExecutorStorage } from "../executor/local-dev-storage";
import { createWorkerExecutor } from "../executor/executor";
import { createProcessorRegistry } from "../processor";
import { createLocalDevQueue } from "../queue/local-dev";
import { DevWorkerStore } from "../store";
import { translatePdfRenderConfig } from "../translate/native";
import { renderTranslationPdf } from "../translate/pdf-render";
import { RenderMemoryError } from "./memory-watch";
import {
  createNativeChromiumPdfRunner,
  nativeHtmlRenderDeps,
  type ChromiumLaunch,
  type ChromiumSeams,
} from "./native";
import {
  HTML_RENDER_DEFAULT_MAX_MEMORY_BYTES,
  resolveNativeHtmlRenderConfig,
} from "./native-config";

const OVER = HTML_RENDER_DEFAULT_MAX_MEMORY_BYTES + 1;

/** A browser that never answers, and the memory it is said to hold. */
function browsers(holds: number | null) {
  let started = 0;
  let ended = 0;
  const launch: ChromiumLaunch = () => {
    started += 1;
    let exit: () => void = () => {};
    const exited = new Promise<void>((resolve) => (exit = resolve));
    return {
      pid: 7,
      pipe: { write: () => {}, onData: () => {}, onClose: () => {} },
      kill: () => {
        ended += 1;
        exit();
      },
      exited,
    };
  };
  const seams: ChromiumSeams = {
    launch,
    resolveOnPath: () => true,
    fs: { mkdtemp: async () => "/tmp/pdfxyz-html-1", rm: async () => {} },
    memoryOf: () => holds,
  };
  return { seams, started: () => started, ended: () => ended };
}

const text = (s: string) => new TextEncoder().encode(s);

const provider: AiProvider = {
  id: "anthropic",
  model: "claude-sonnet-5",
  async complete() {
    return {
      ok: true,
      text: "Un document authentique.",
      model: "claude-sonnet-5",
      usage: { inputTokens: 1_000, outputTokens: 400 },
    };
  },
};
const SOURCE = "A genuine document with content to translate.";

let store: DevWorkerStore;
const previous = process.env[RATE_LIMIT_ENV.provider];
beforeEach(() => {
  process.env[RATE_LIMIT_ENV.provider] = "local-memory";
  resetRateLimitGuardForTests();
  store = new DevWorkerStore();
});
afterEach(() => {
  if (previous === undefined) delete process.env[RATE_LIMIT_ENV.provider];
  else process.env[RATE_LIMIT_ENV.provider] = previous;
  resetRateLimitGuardForTests();
});

/** One job through the queue until nothing is left to try. */
async function job(
  tool: string,
  seams: ChromiumSeams,
  file: { name: string; type: string; bytes: Uint8Array } | null,
  options: Record<string, unknown> = {},
  env: Record<string, string> = {},
) {
  const inputs: string[] = [];
  if (file) {
    const slot = store.reserveSlot({
      sessionId: "sess_test00000",
      filename: file.name,
      contentType: file.type,
      declaredBytes: file.bytes.byteLength,
    });
    store.putBytes(slot.fileId, file.bytes);
    inputs.push(slot.fileId);
  }
  const queue = createLocalDevQueue({ store });
  const at = new Date();
  await queue.submit({
    job: {
      jobId: "job_memory0000",
      tool,
      capability: "secure-worker",
      status: "queued",
      progress: 0,
      createdAt: at.toISOString(),
      updatedAt: at.toISOString(),
      expiresAt: new Date(at.getTime() + 60 * 60_000).toISOString(),
      retention: DEFAULT_RETENTION,
    },
    inputs,
    options,
  });
  const chromium = createNativeChromiumPdfRunner(
    translatePdfRenderConfig(resolveNativeHtmlRenderConfig(env)),
    seams,
  );
  await createWorkerExecutor({
    queue,
    storage: createLocalDevExecutorStorage({ store }),
    registry: createProcessorRegistry({
      htmlRender: nativeHtmlRenderDeps(env, seams),
      epubRender: nativeEpubRenderDeps(env, seams),
      translate: {
        provider,
        extract: async () => ({
          pageCount: 1,
          pages: [
            { pageNumber: 1, text: SOURCE, characterCount: SOURCE.length },
          ],
          text: SOURCE,
          characterCount: SOURCE.length,
          hasText: true,
        }),
        pdf: {
          languages: () => new Set(["fr"]),
          render: ({ input, signal }) =>
            renderTranslationPdf({
              chromium,
              readBack: async () => "",
              input,
              ...(signal ? { signal } : {}),
            }),
        },
      },
    }),
  }).drain();
  return store.getJob("job_memory0000")!;
}

const zipped = async () => {
  const zip = new JSZip();
  zip.file("index.html", "<h1>Hello</h1>");
  return zip.generateAsync({ type: "uint8array" });
};

describe("a job whose browser holds more than one job may have", () => {
  const cases: [
    string,
    string,
    () => Promise<Parameters<typeof job>[2]>,
    Record<string, unknown>,
    string,
  ][] = [
    [
      "an HTML file",
      "html-to-pdf",
      async () => ({
        name: "a.html",
        type: "text/html",
        bytes: text("<h1>Hello</h1>"),
      }),
      {},
      "This HTML file needed more memory to print than HTML to PDF gives one page, so nothing was converted and it is not tried again. Split it into smaller pages, or take part of it out, and try again.",
    ],
    [
      "a ZIP",
      "html-to-pdf",
      async () => ({
        name: "a.zip",
        type: "application/zip",
        bytes: await zipped(),
      }),
      {},
      "This ZIP's page needed more memory to print than HTML to PDF gives one page, so nothing was converted and it is not tried again. Split it into smaller pages, or take part of it out, and try again.",
    ],
    [
      "a webpage",
      "webpage-to-pdf",
      async () => null,
      { url: "https://public.example/" },
      "This webpage needed more memory to print than Webpage to PDF gives one page, so nothing was converted and it is not tried again. If the site has a shorter or a print version of the page, try that address.",
    ],
    [
      "a book",
      "epub-to-pdf",
      async () => ({
        name: "a.epub",
        type: "application/epub+zip",
        bytes: await epub2Book(),
      }),
      {},
      "This book needed more memory to print than our server gives one file, so nothing was converted, and trying again would need just as much. Split it into parts with an e-book editor and convert each one.",
    ],
  ];

  it.each(cases)(
    "%s is refused once, in its own words",
    async (_, tool, file, options, message) => {
      const { seams, started, ended } = browsers(OVER);
      const done = await job(tool, seams, await file(), options);
      expect(done.status).toBe("failed");
      expect(done.error).toEqual({
        code: "unprocessable_entity",
        message,
        retryable: false,
      });
      expect([started(), ended()], "browsers started and ended").toEqual([
        1, 1,
      ]);
    },
  );

  it("a translation is delivered without its PDF, once, and charged as after the time limit", async () => {
    const translated = async (holds: number | null, env = {}) => {
      store = new DevWorkerStore();
      resetRateLimitGuardForTests();
      const browser = browsers(holds);
      const done = await job(
        "translate-pdf",
        browser.seams,
        { name: "a.pdf", type: "application/pdf", bytes: text("%PDF-1.7") },
        { targetLanguage: "fr" },
        env,
      );
      return { ...browser, done, used: (await peekAiSpendCeiling()).used };
    };
    const late = await translated(null, { PDFXYZ_HTML_RENDER_TIMEOUT_MS: "9" });
    expect(late.done.results?.ai?.pdf).toMatchObject({ reason: "timeout" });
    const { done, used, started, ended } = await translated(OVER);
    expect(done.status).toBe("completed");
    expect(done.artifacts?.map((a) => a.contentType)).toEqual([
      "application/zip",
    ]);
    expect(done.results?.ai?.pdf).toEqual({
      rendered: false,
      reason: "out_of_memory",
    });
    expect([started(), ended()]).toEqual([1, 1]);
    expect(used).toBeGreaterThan(0);
    expect(used).toBe(late.used);
    expect(done.results?.ai?.usage).toEqual(late.done.results?.ai?.usage);
  });

  it("the operator's own number is the one that counts", async () => {
    const env = { PDFXYZ_HTML_RENDER_MAX_MEMORY_BYTES: "1000" };
    const { seams, started } = browsers(1001);
    const file = {
      name: "a.html",
      type: "text/html",
      bytes: text("<h1>Hello</h1>"),
    };
    const done = await job("html-to-pdf", seams, file, {}, env);
    expect(done.error?.message).toMatch(/more memory/);
    expect(started()).toBe(1);
  });
});

/**
 * The limit is the runner's, not its caller's: a config that names none is
 * held to the default, so a new tool cannot print without one.
 */
describe("a runner whose config names no memory limit", () => {
  const config = { ...resolveNativeHtmlRenderConfig({}), timeoutMs: 1_500 };
  delete config.maxMemoryBytes;

  it("stops at the default", async () => {
    const { seams } = browsers(OVER);
    const error = await createNativeChromiumPdfRunner(config, seams)
      .renderHtml(text("<p>a</p>"))
      .catch((e: unknown) => e);
    expect(error).toEqual(
      new RenderMemoryError(HTML_RENDER_DEFAULT_MAX_MEMORY_BYTES),
    );
  });

  it("not below it, and not where the memory cannot be read", async () => {
    for (const holds of [HTML_RENDER_DEFAULT_MAX_MEMORY_BYTES, null]) {
      const { seams } = browsers(holds);
      const looks = vi.fn(seams.memoryOf!);
      const error = await createNativeChromiumPdfRunner(config, {
        ...seams,
        memoryOf: looks,
      })
        .renderHtml(text("<p>a</p>"))
        .catch((e: unknown) => e);
      expect(looks, "it looked").toHaveBeenCalledWith(7);
      expect(error).toMatchObject({ name: "RenderTimeoutError" });
    }
  });
});
