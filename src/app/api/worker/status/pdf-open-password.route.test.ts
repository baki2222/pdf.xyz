// @vitest-environment node
/**
 * HEARTBEAT to the two routes that decide the PDF password field of PDF to
 * Word, PDF to Excel, PDF to PowerPoint and Extract Tables, through the REAL
 * routes (audit wave 2: pdf-to-word#8, pdf-to-powerpoint#7,
 * extract-tables#6):
 *
 *   - `GET /api/worker/status` gives `pdfOpenPassword`, which the panels
 *     show the field on;
 *   - `POST /api/jobs` for each of the four tools carrying `password`.
 *
 * An image built before the field DROPS the password and refuses the file as
 * locked, so for every beat the two must agree: an OLD worker (no key), a
 * stale beat, a worker saying false, one proving only ANOTHER key (the
 * sibling `ocrOwnerPassword`), or none at all is not offered the field and
 * the job is refused with the typed message; a NEW worker on a fresh beat is
 * offered it and the job is admitted. A job WITHOUT the key is admitted on
 * every beat, and so is Unlock PDF's own `password` (controls).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REQUIRED_WORKER_ENV } from "@/lib/jobs";
import {
  PDF_OPEN_PASSWORD_NOT_RUNNING_MESSAGE,
  PDF_OPEN_PASSWORD_TOOLS,
} from "@/lib/jobs/pdf-open-password";
import { PDF_TO_SVG_TOOL } from "@/lib/jobs/pdf-to-svg-options";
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

const CLIENT_IP = "203.0.113.63";
const HOUR = 3_600_000;
const PASSWORD = "open-route-test";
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
  return ((await response.json()) as { pdfOpenPassword?: unknown })
    .pdfOpenPassword;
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
        inputs: ["f_openpassword001"],
        options,
      }),
    }),
  );
  const text = await response.text();
  const body = JSON.parse(text) as { error?: { message?: string } };
  return { status: response.status, message: body.error?.message, text };
}

const CASES = [
  ["an OLD worker: no pdfOpenPassword key", false, "drop"],
  ["a NEW worker on a fresh beat", true, "fresh"],
  ["a NEW worker on a STALE beat", false, "stale"],
  ["a worker that says false", false, "false"],
  ["csvImportOptions proven, pdfOpenPassword false", false, "sibling-only"],
  ["no heartbeat at all", false, "none"],
] as const;

type Shape = (typeof CASES)[number][2];

/** Does a fresh beat say anything at all? */
const runsNow = (shape: Shape) => shape !== "stale" && shape !== "none";

async function publish(shape: Shape): Promise<void> {
  if (shape === "none") return publishHeartbeat(route, null);
  if (shape === "sibling-only")
    return publishHeartbeat(
      route,
      beat(
        { ocrOwnerPassword: true, pdfOpenPassword: false, pdfToSvg: true },
        Date.now(),
      ),
    );
  return publishHeartbeat(
    route,
    beat(
      // The tool itself runs on every beat here: PDF to SVG has a gate of its
      // own (`pdf-to-svg.route.test.ts`), which must not answer for this one.
      { pdfOpenPassword: shape !== "false", pdfToSvg: true },
      shape === "stale" ? Date.now() - 24 * HOUR : Date.now(),
      shape === "drop" ? "pdfOpenPassword" : undefined,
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

describe("a typed PDF password: the offer and the gate agree, beat by beat", () => {
  it("health: one beat proves the key, and the five tools are asked", () => {
    expect(CASES.length).toBeGreaterThanOrEqual(6);
    expect(CASES.filter(([, expected]) => expected)).toHaveLength(1);
    expect(PDF_OPEN_PASSWORD_TOOLS).toHaveLength(5);
  });

  it.each(CASES)("%s: %s", async (_name, expected, shape) => {
    await publish(shape);
    expect(await offered()).toBe(expected);
    for (const tool of PDF_OPEN_PASSWORD_TOOLS) {
      const admitted = await job(tool, { password: PASSWORD });
      expect(admitted.status < 300, tool).toBe(expected);
      if (!expected)
        expect(admitted, tool).toMatchObject({
          status: 501,
          // On a beat nobody reads, PDF to SVG is refused by one gate or the
          // other; both leave the file alone.
          message:
            tool === PDF_TO_SVG_TOOL && !runsNow(shape)
              ? expect.stringMatching(/Nothing was processed\./)
              : PDF_OPEN_PASSWORD_NOT_RUNNING_MESSAGE,
        });
      // The password is in no response, admitted or refused.
      expect(admitted.text).not.toContain(PASSWORD);
    }
  });

  it.each(CASES)(
    "without the key, and for Unlock PDF, admitted whatever the beat: %s",
    async (_name, _expected, shape) => {
      await publish(shape);
      for (const tool of PDF_OPEN_PASSWORD_TOOLS)
        if (tool !== PDF_TO_SVG_TOOL || runsNow(shape))
          expect((await job(tool, {})).status, tool).toBeLessThan(300);
      expect(
        (await job("unlock-pdf", { password: PASSWORD })).status,
      ).toBeLessThan(300);
    },
  );
});
