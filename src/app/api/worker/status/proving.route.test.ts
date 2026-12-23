// @vitest-environment node
/**
 * A worker that has just started takes jobs while it proves what it can do
 * (`daemon/warm-start.ts`). What its heartbeat leaves open, through the REAL
 * routes that read it:
 *
 *   - `GET /api/worker/status` offers nothing on a pending proof, and says
 *     `proving`, so that a page asks again;
 *   - `POST /api/jobs` takes a job that names the option all the same: the
 *     gate is there for an image built before the feature, and that image
 *     cannot name it. A proof that failed is refused as one that said no;
 *   - `GET /api/worker/operations` tells "still proving" (unknown) from
 *     "missing" (blocked), and names the build either way.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REQUIRED_WORKER_ENV } from "@/lib/jobs";
import { RATE_LIMIT_ENV } from "@/lib/ratelimit";
import { resetRateLimitGuardForTests } from "@/lib/ratelimit/guard";
import {
  PROVED_CAPABILITIES,
  type ProvedKey,
} from "@/lib/workers/daemon/proved-capabilities";
import {
  buildHeartbeat,
  emptyCapabilities,
  runningWorkerEnforcesAiReadCap,
  serializeHeartbeat,
  type HeartbeatCapabilities,
} from "@/lib/workers/heartbeat";
import { TRANSLATE_LANGUAGES } from "@/lib/jobs/translate-pdf";
import {
  publishHeartbeat,
  unwireJobRoute,
  wireJobRoute,
  type WiredJobRoute,
} from "@/tests/wired-job-route";
import { POST as createJob } from "../../jobs/route";
import { GET as operations } from "../operations/route";
import { GET } from "./route";

const KEYS = Object.keys(PROVED_CAPABILITIES) as ProvedKey[];
const FINGERPRINT = "0123456789ab";
let route: WiredJobRoute;

/** Everything a worker can say yes to. */
const ALL = Object.fromEntries(
  Object.entries(emptyCapabilities()).map(([key, value]) => [
    key,
    typeof value === "boolean"
      ? true
      : key === "ocrLanguages"
        ? ["eng"]
        : TRANSLATE_LANGUAGES,
  ]),
) as unknown as HeartbeatCapabilities;

function publish(
  open: { pending?: ProvedKey[]; failed?: ProvedKey[] },
  at = Date.now(),
  capabilities = ALL,
): Promise<void> {
  return publishHeartbeat(
    route,
    serializeHeartbeat(
      buildHeartbeat({
        mode: "loop",
        fingerprint: FINGERPRINT,
        capabilities,
        ...open,
        at,
      }),
    ),
  );
}

async function status(): Promise<Record<string, unknown>> {
  const response = await GET(new Request("http://localhost/api/worker/status"));
  expect(response.status).toBe(200);
  return (await response.json()) as Record<string, unknown>;
}

async function row(): Promise<{ health: string; detail: string }> {
  const response = await operations(
    new Request("http://localhost/api/worker/operations"),
  );
  const { subsystems } = (await response.json()) as {
    subsystems: { id: string; health: string; detail: string }[];
  };
  return subsystems.find((s) => s.id === "worker-capability")!;
}

/** One job for each option the job route gates on a proof. */
const JOBS = [
  ["csvImportOptions", "excel-to-pdf", { csvDelimiter: "semicolon" }],
  ["htmlZip", "html-to-pdf", { entry: "index.html" }],
  ["ocrOwnerPassword", "ocr-pdf", { ownerPassword: "a password" }],
  ["pdfOpenPassword", "pdf-to-word", { password: "a password" }],
] as const satisfies readonly (readonly [
  ProvedKey,
  string,
  Record<string, unknown>,
])[];

async function submit(tool: string, options: Record<string, unknown>) {
  const response = await createJob(
    new Request("http://localhost/api/jobs", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.62",
      },
      body: JSON.stringify({ tool, inputs: ["f_proving000001"], options }),
    }),
  );
  return response.status;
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

describe("a worker that is still proving", () => {
  it("is a worker that takes jobs, and offers nothing it has not proved", async () => {
    await publish({});
    const done = await status();
    await publish({ pending: KEYS });
    const now = await status();
    expect(now.proving).toBe(true);
    expect(done).not.toHaveProperty("proving");
    // It is there, and the tool pages are open.
    expect(now.pipeline).toEqual(done.pipeline);
    expect(now.ocr).toEqual(done.ocr);
    // Health: each of these is offered once it is proved.
    const offers = KEYS.filter((key) => key in done);
    expect(offers.length).toBeGreaterThan(10);
    for (const key of offers) {
      const empty = key === "translatePdfLanguages" ? [] : false;
      expect(done[key], key).not.toEqual(empty);
      expect(now[key], key).toEqual(empty);
    }
  });

  it.each(JOBS)(
    "%s: the job is taken while its proof is pending",
    async (key, tool, options) => {
      await publish({ pending: [key] });
      expect(await submit(tool, options)).toBeLessThan(300);
      // The gate still stands for everything else that says no.
      await publish({ failed: [key] });
      expect(await submit(tool, options)).toBe(501);
      await publish({}, Date.now(), { ...ALL, [key]: false });
      expect(await submit(tool, options)).toBe(501);
      await publish({ pending: [key] }, Date.now() - 3_600_000);
      expect(await submit(tool, options)).toBe(501);
    },
  );

  it("no price rests on a pending proof", async () => {
    await publish({});
    expect(await runningWorkerEnforcesAiReadCap()).toBe(true);
    await publish({ pending: ["aiReadCap"] });
    expect(await runningWorkerEnforcesAiReadCap()).toBe(false);
  });
});

describe("the operations view", () => {
  it("still proving is unknown, not missing, and names the build", async () => {
    await publish({ pending: ["htmlZip"] });
    const seen = await row();
    expect(seen.health).toBe("unknown");
    // What `publish.yml` waits for: the new build is the one that answers.
    expect(seen.detail).toContain(`Running build ${FINGERPRINT}.`);
    expect(seen.detail).toContain("still proving");
    expect(seen.detail).not.toContain("did not prove");
    await publish({});
    expect((await row()).health).toBe("ok");
  });

  it("a proof that did not finish is a gap, said as what it is", async () => {
    await publish({ pending: ["htmlZip"], failed: ["docxTables"] });
    const seen = await row();
    expect(seen.health).toBe("blocked");
    expect(seen.detail).toContain("The proof itself did not finish for");
    expect(seen.detail).toContain("still proving");
    // A plain "no" is not called an unfinished proof.
    await publish({}, Date.now(), { ...ALL, docxTables: false });
    const no = await row();
    expect(no.health).toBe("blocked");
    expect(no.detail).not.toContain("did not finish");
  });
});
