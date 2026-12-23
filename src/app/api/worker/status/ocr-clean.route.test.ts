// @vitest-environment node
/**
 * HEARTBEAT to the two routes that decide "Clean up noisy scans" (audit
 * ocr-pdf#7), through the REAL routes: `GET /api/worker/status` gives
 * `ocrClean`, which the panels let the box be ticked on, and `POST /api/jobs`
 * admits a job carrying `cleanScan`.
 *
 * An image built before the option DROPS the key and reads the scan as it is,
 * without a word, so for every beat the two must agree. A job WITHOUT the key
 * is admitted on every beat (control).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REQUIRED_WORKER_ENV } from "@/lib/jobs";
import { OCR_CLEAN_NOT_RUNNING_MESSAGE } from "@/lib/jobs/ocr-clean";
import { OCR_CLEAN_TOOLS } from "@/lib/workers/ocr-clean-capability";
import { RATE_LIMIT_ENV } from "@/lib/ratelimit";
import { resetRateLimitGuardForTests } from "@/lib/ratelimit/guard";
import {
  buildHeartbeat,
  emptyCapabilities,
  serializeHeartbeat,
  type HeartbeatCapabilities,
} from "@/lib/workers/heartbeat";
import {
  publishHeartbeat,
  unwireJobRoute,
  wireJobRoute,
  type WiredJobRoute,
} from "@/tests/wired-job-route";
import { POST as createJob } from "../../jobs/route";
import { GET } from "./route";

const CLIENT_IP = "203.0.113.64";
const HOUR = 3_600_000;
/** What the panel of each tool sends. */
const asked = (tool: string, clean: boolean) => ({
  languages: ["eng"],
  ...(tool === "ocr-pdf" ? {} : { ocr: true }),
  ...(clean ? { cleanScan: true } : {}),
});
let route: WiredJobRoute;

function beat(
  caps: Partial<HeartbeatCapabilities>,
  at: number,
  drop?: keyof HeartbeatCapabilities,
): string {
  const record = JSON.parse(
    serializeHeartbeat(
      buildHeartbeat({
        mode: "loop",
        capabilities: { ...emptyCapabilities(), ...caps },
        at,
      }),
    ),
  ) as { capabilities: Record<string, unknown> };
  if (drop) delete record.capabilities[drop];
  return JSON.stringify(record);
}

async function offered(): Promise<unknown> {
  const response = await GET(new Request("http://localhost/api/worker/status"));
  expect(response.status).toBe(200);
  return ((await response.json()) as { ocrClean?: unknown }).ocrClean;
}

async function job(tool: string, options: Record<string, unknown>) {
  const response = await createJob(
    new Request("http://localhost/api/jobs", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": CLIENT_IP,
      },
      body: JSON.stringify({
        tool,
        inputs: ["f_cleanscan0001"],
        options,
      }),
    }),
  );
  const text = await response.text();
  const body = JSON.parse(text) as { error?: { message?: string } };
  return { status: response.status, message: body.error?.message, text };
}

const CASES = [
  ["an OLD worker: no ocrClean key", false, "drop"],
  ["a NEW worker on a fresh beat", true, "fresh"],
  ["a NEW worker on a STALE beat", false, "stale"],
  ["a worker that says false", false, "false"],
  ["ocrOwnerPassword proven, ocrClean false", false, "sibling-only"],
  ["no heartbeat at all", false, "none"],
] as const;

type Shape = (typeof CASES)[number][2];

async function publish(shape: Shape): Promise<void> {
  if (shape === "none") return publishHeartbeat(route, null);
  if (shape === "sibling-only")
    return publishHeartbeat(
      route,
      beat({ ocrOwnerPassword: true, ocrClean: false }, Date.now()),
    );
  return publishHeartbeat(
    route,
    beat(
      { ocrClean: shape !== "false" },
      shape === "stale" ? Date.now() - 24 * HOUR : Date.now(),
      shape === "drop" ? "ocrClean" : undefined,
    ),
  );
}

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

describe("the clean-up of noisy scans: the offer and the gate agree, beat by beat", () => {
  it("health: one beat proves the key, and all five tools are asked", () => {
    expect(CASES.length).toBeGreaterThanOrEqual(6);
    expect(CASES.filter(([, expected]) => expected)).toHaveLength(1);
    expect(OCR_CLEAN_TOOLS).toHaveLength(5);
  });

  it.each(CASES)("%s: %s", async (_name, expected, shape) => {
    await publish(shape);
    expect(await offered()).toBe(expected);
    for (const tool of OCR_CLEAN_TOOLS) {
      const admitted = await job(tool, asked(tool, true));
      expect(admitted.status < 300, tool).toBe(expected);
      if (!expected)
        expect(admitted, tool).toMatchObject({
          status: 501,
          message: OCR_CLEAN_NOT_RUNNING_MESSAGE,
        });
    }
  });

  it.each(CASES)(
    "without the key, admitted whatever the beat: %s",
    async (_name, _expected, shape) => {
      await publish(shape);
      for (const tool of OCR_CLEAN_TOOLS)
        expect((await job(tool, asked(tool, false))).status, tool).toBeLessThan(
          300,
        );
    },
  );
});
