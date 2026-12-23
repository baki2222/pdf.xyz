// @vitest-environment node
/**
 * The in-image start proof (`scripts/worker-start-proof.ts`) starts what the
 * image starts, is run by the container job, and says no when a start goes
 * wrong. The start itself needs the image, so it is CI's; its verdict is
 * pinned here.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DAEMON,
  judgeStart,
  SLOW,
  type StartRecord,
} from "../../scripts/worker-start-proof";
import { PROVED_CAPABILITIES } from "@/lib/workers/daemon/proved-capabilities";
import {
  PROOF_YIELD_MS,
  PROOF_YIELD_TOTAL_MS,
} from "@/lib/workers/daemon/warm-start";
import { workerCommand } from "@/tests/worker-command";

const PROVED = ["htmlZip", "docxTables"];
const at = (ms: number, line: Record<string, unknown>) => ({ ms, line });
const beat = (
  ms: number,
  caps: string[],
  pending: string[],
  failed?: string[],
) =>
  at(ms, {
    capabilities: Object.fromEntries(["ocr", ...caps].map((k) => [k, true])),
    ...(pending.length ? { pending } : {}),
    ...(failed ? { failed } : {}),
  });
const JOB = { tool: "html-to-pdf", id: "job_1", delivered: true };

const GOOD: StartRecord = {
  lines: [
    at(100, { event: "claimed", jobId: "job_1" }),
    at(200, { event: "proof", key: "htmlZip", outcome: "yes" }),
    at(400, { event: "proof", key: "docxTables", outcome: "no" }),
    at(401, { event: "heartbeat_proofs" }),
  ],
  beats: [
    beat(50, [], PROVED),
    beat(300, ["htmlZip"], ["docxTables"]),
    beat(500, PROVED, []),
  ],
  jobs: [JOB],
};
const judge = (over: Partial<StartRecord>) =>
  judgeStart({ ...GOOD, ...over }, PROVED).join("; ");

describe("the verdict on a start", () => {
  it("is good for a job claimed beside the proofs and beats that say so", () => {
    expect(judge({})).toBe("");
  });

  it("names each way a start goes wrong", () => {
    const [claimed, ...rest] = GOOD.lines;
    // What every worker did until 2026-12-23: proofs, then the queue.
    expect(judge({ lines: [...rest, claimed!], beats: [GOOD.beats[2]!] })).toBe(
      "html-to-pdf: claimed only after the proofs had ended; no heartbeat was published while a proof was still to run",
    );
    expect(judge({ lines: rest })).toContain("never claimed");
    expect(judge({ lines: GOOD.lines.slice(0, 3) })).toBe(
      "the proofs never ended",
    );
    expect(judge({ jobs: [] })).toContain("no job was sent");
    expect(judge({ jobs: [{ ...JOB, delivered: false }] })).toContain(
      "delivered nothing",
    );
    // Over a visitor's job, unless it has waited its full turn.
    const over = (ms: number) =>
      judge({
        lines: [
          ...GOOD.lines.slice(0, 1),
          at(ms, { event: "proof_started", key: "htmlZip" }),
          at(ms, { event: "tick" }),
          ...GOOD.lines.slice(1),
        ],
      });
    expect(over(150)).toBe("htmlZip: proved over a running job");
    expect(over(150 + PROOF_YIELD_MS)).not.toContain("over a running job");
    // Or unless the proofs have given way for long enough already.
    const turns = PROOF_YIELD_TOTAL_MS / PROOF_YIELD_MS;
    const late = (waits: number) =>
      judge({
        lines: [
          GOOD.lines[0]!,
          ...Array.from({ length: waits }, (_, turn) => {
            const ms = 100 + (turn + 1) * PROOF_YIELD_MS;
            return [
              at(ms, { event: "proof_started", key: "htmlZip" }),
              at(ms, { event: "proof", key: "htmlZip", outcome: "yes" }),
            ];
          }).flat(),
          at(100 + waits * PROOF_YIELD_MS, {
            event: "proof_started",
            key: "docxTables",
          }),
          at(101 + waits * PROOF_YIELD_MS, { event: "heartbeat_proofs" }),
        ],
      });
    expect(late(turns - 1)).toContain("docxTables: proved over a running job");
    expect(late(turns)).not.toContain("over a running job");
    // A value, even a false one, before its proof has answered.
    expect(
      judge({ beats: [beat(50, PROVED, PROVED), GOOD.beats[2]!] }),
    ).toContain("published before it was proved: htmlZip, docxTables");
    // Silence is not an answer either.
    expect(
      judge({ beats: [beat(50, [], ["htmlZip"]), GOOD.beats[2]!] }),
    ).toContain("neither published nor pending: docxTables");
    // The health check's beat over the daemon's.
    expect(
      judge({ beats: [GOOD.beats[1]!, GOOD.beats[0]!, GOOD.beats[2]!] }),
    ).toContain("said less than an earlier one");
    expect(judge({ beats: GOOD.beats.slice(0, 2) })).toContain(
      "the last heartbeat still has proofs to run",
    );
    expect(
      judge({
        beats: [GOOD.beats[0]!, beat(500, ["htmlZip"], [], ["docxTables"])],
      }),
    ).toBe("did not finish: docxTables");
  });
});

describe("the proof runs, on what the image runs", () => {
  it("starts the image's own command", () => {
    expect([...DAEMON]).toEqual([...workerCommand(process.cwd()).daemon]);
    expect(Object.keys(PROVED_CAPABILITIES)).toContain(SLOW);
  });

  it("container.yml runs both halves in the image, with no network", () => {
    const run = readFileSync(
      path.join(process.cwd(), ".github/workflows/container.yml"),
      "utf8",
    )
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.startsWith("run: "));
    const command =
      "run: docker run --rm --network none --no-healthcheck pdfxyz-worker:ci node --import tsx scripts/worker-start-proof.ts";
    expect(run).toContain(command);
    expect(run).toContain(`${command} --stop`);
  });
});
