// @vitest-environment node
/**
 * HEARTBEAT to the two routes that decide SVG to PDF (audit
 * catalogue-missing-tools#10), through the REAL routes: `GET
 * /api/worker/status` gives `svgToPdf`, which the page runs on, and `POST
 * /api/jobs` admits the job.
 *
 * The web can be live before the worker image that has the tool. Then nothing
 * may be queued: that image has no processor for it, so for every beat the two
 * must agree. PDF to Word is admitted on every beat (control).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REQUIRED_WORKER_ENV } from "@/lib/jobs";
import {
  SVG_TO_PDF_TOOL,
  DRAWINGS_NOT_RUNNING_MESSAGE,
} from "@/lib/jobs/svg-to-pdf-options";
import { RATE_LIMIT_ENV } from "@/lib/ratelimit";
import { resetRateLimitGuardForTests } from "@/lib/ratelimit/guard";
import {
  buildHeartbeat,
  emptyCapabilities,
  serializeHeartbeat,
} from "@/lib/workers/heartbeat";
import {
  publishHeartbeat,
  unwireJobRoute,
  wireJobRoute,
  type WiredJobRoute,
} from "@/tests/wired-job-route";
import { POST as createJob } from "../../jobs/route";
import { GET } from "./route";

let route: WiredJobRoute;

function beat(svgToPdf: boolean, ageMs: number, drop = false): string {
  const record = JSON.parse(
    serializeHeartbeat(
      buildHeartbeat({
        mode: "loop",
        capabilities: { ...emptyCapabilities(), svgToPdf },
        at: Date.now() - ageMs,
      }),
    ),
  ) as { capabilities: Record<string, unknown> };
  if (drop) delete record.capabilities.svgToPdf;
  return JSON.stringify(record);
}

async function job(tool: string, options = {}) {
  const response = await createJob(
    new Request("http://localhost/api/jobs", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.66",
      },
      body: JSON.stringify({
        tool,
        inputs: ["f_svgtopdf0001"],
        options,
      }),
    }),
  );
  const body = (await response.json()) as { error?: { message?: string } };
  return { status: response.status, message: body.error?.message };
}

const DAY = 24 * 3_600_000;
const CASES: [string, boolean, () => string | null][] = [
  ["an OLD worker: no such key", false, () => beat(true, 0, true)],
  ["a worker that proves it, on a fresh beat", true, () => beat(true, 0)],
  ["a worker that says false", false, () => beat(false, 0)],
  ["a STALE beat", false, () => beat(true, DAY)],
  ["no heartbeat at all", false, () => null],
];

beforeEach(() => {
  resetRateLimitGuardForTests();
  for (const name of REQUIRED_WORKER_ENV) delete process.env[name];
  process.env[RATE_LIMIT_ENV.provider] = "local-memory";
  route = wireJobRoute();
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetRateLimitGuardForTests();
  delete process.env[RATE_LIMIT_ENV.provider];
  unwireJobRoute();
});

describe("SVG to PDF: the page and the gate agree, beat by beat", () => {
  it.each(CASES)("%s: %s", async (_name, expected, make) => {
    await publishHeartbeat(route, make());
    const status = (await (
      await GET(new Request("http://localhost/api/worker/status"))
    ).json()) as { svgToPdf?: unknown };
    expect(status.svgToPdf).toBe(expected);
    const asked = await job(SVG_TO_PDF_TOOL, { page: "a4" });
    if (expected) expect(asked.status).toBeLessThan(300);
    else
      expect(asked).toEqual({
        status: 501,
        message: DRAWINGS_NOT_RUNNING_MESSAGE,
      });
    expect((await job("pdf-to-word")).status).toBeLessThan(300);
  });
});
