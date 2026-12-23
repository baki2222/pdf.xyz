// @vitest-environment jsdom
/**
 * ONE status check per page, shared by every panel on it (spec C.2, E.10).
 *
 * Before WP-10 every panel ran its own copy of the effect — and Compress
 * PDF's deep panel a fourteenth — so a page with two worker surfaces asked
 * twice, a remount asked again, and one dropped request left the page on
 * "unavailable" until a reload. These pin the shared hook's contract: one
 * in-flight request however many mount, a 30s cache, two backed-off retries
 * on a network or 5xx failure, and a 429's `Retry-After` honoured (capped at
 * 30s) rather than retried into.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { READY_WORKER_STATUS } from "@/tests/ready-worker-status";
import {
  STATUS_CACHE_MS,
  resetWorkerStatusForTests,
  useWorkerStatus,
} from "./use-worker-status";
import {
  RECHECK_MS,
  RECHECKS,
  SLOW_RECHECK_MS,
  SLOW_RECHECKS,
} from "./worker-recheck";

function Probe({ id }: { id: string }) {
  const { phase, limited } = useWorkerStatus();
  return (
    <p data-testid={id}>
      {phase}
      {limited ? " limited" : ""}
    </p>
  );
}

const ok = () =>
  new Response(JSON.stringify(READY_WORKER_STATUS), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Enough turns of the event loop for another question to have been asked. */
async function turns() {
  for (let i = 0; i < 100; i++)
    await act(() => new Promise<void>((resolve) => setImmediate(resolve)));
}

function setup(
  replies: Array<() => Response | Promise<Response>>,
  clock = { now: 0 },
) {
  const sleeps: number[] = [];
  resetWorkerStatusForTests({
    now: () => clock.now,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  let i = 0;
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    expect(String(input)).toBe("/api/worker/status");
    const reply = replies[Math.min(i++, replies.length - 1)]!;
    return reply();
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, sleeps, clock };
}

describe("useWorkerStatus", () => {
  it("asks once however many panels mount", async () => {
    const { fetchMock } = setup([ok]);
    render(
      <>
        <Probe id="a" />
        <Probe id="b" />
        <Probe id="c" />
      </>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("c")).toHaveTextContent("ready"),
    );
    expect(screen.getByTestId("a")).toHaveTextContent("ready");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("serves a remount from the cache for 30s, then asks again", async () => {
    const clock = { now: 0 };
    const { fetchMock } = setup([ok], clock);
    const first = render(<Probe id="a" />);
    await waitFor(() =>
      expect(screen.getByTestId("a")).toHaveTextContent("ready"),
    );
    first.unmount();
    clock.now = STATUS_CACHE_MS - 1;
    const second = render(<Probe id="a" />);
    await waitFor(() =>
      expect(screen.getByTestId("a")).toHaveTextContent("ready"),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    second.unmount();
    clock.now = STATUS_CACHE_MS + 1;
    render(<Probe id="a" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(STATUS_CACHE_MS).toBe(30_000);
  });

  it("retries a network or 5xx failure twice, backing off, then answers", async () => {
    const { fetchMock, sleeps } = setup([
      () => Promise.reject(new TypeError("Failed to fetch")),
      () => new Response("", { status: 503 }),
      ok,
    ]);
    render(<Probe id="a" />);
    await waitFor(() =>
      expect(screen.getByTestId("a")).toHaveTextContent("ready"),
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(sleeps.length).toBe(2);
    expect(sleeps[1]!).toBeGreaterThan(sleeps[0]!);
  });

  it("gives up after the two retries, and retry() asks again", async () => {
    const { fetchMock } = setup([
      () => new Response("", { status: 502 }),
      () => new Response("", { status: 502 }),
      () => new Response("", { status: 502 }),
      ok,
    ]);
    function Retrying() {
      const s = useWorkerStatus();
      return (
        <button type="button" data-testid="r" onClick={s.retry}>
          {s.phase}
        </button>
      );
    }
    render(<Retrying />);
    await waitFor(() =>
      expect(screen.getByTestId("r")).toHaveTextContent("error"),
    );
    expect(fetchMock).toHaveBeenCalledTimes(3);
    act(() => screen.getByTestId("r").click());
    await waitFor(() =>
      expect(screen.getByTestId("r")).toHaveTextContent("ready"),
    );
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("a 429 waits Retry-After (capped at 30s) and is not retried into", async () => {
    const { fetchMock, sleeps } = setup([
      () => new Response("", { status: 429, headers: { "retry-after": "7" } }),
    ]);
    render(<Probe id="a" />);
    await waitFor(() =>
      expect(screen.getByTestId("a")).toHaveTextContent("error limited"),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sleeps).toEqual([7000]);

    const capped = setup([
      () =>
        new Response("", { status: 429, headers: { "retry-after": "600" } }),
    ]);
    render(<Probe id="b" />);
    await waitFor(() =>
      expect(screen.getByTestId("b")).toHaveTextContent("error limited"),
    );
    expect(capped.sleeps).toEqual([30_000]);
  });

  it("a page opened while the worker is still proving is offered the rest by itself", async () => {
    const answer = (over: object) => () =>
      Response.json({ ...READY_WORKER_STATUS, ...over });
    const { fetchMock, sleeps } = setup([
      answer({ proving: true, htmlZip: false }),
      answer({ proving: true, htmlZip: false }),
      // A blip, or a limiter, is not an answer and not the end.
      () => new Response("", { status: 429 }),
      answer({ htmlZip: true }),
    ]);
    const phases: string[] = [];
    function Page() {
      const { phase, status, update } = useWorkerStatus();
      phases.push(phase);
      return (
        <>
          <p data-testid="a">{String(status?.htmlZip)}</p>
          {update && <button onClick={update}>more</button>}
        </>
      );
    }
    render(<Page />);
    // Offered, and not drawn over what the visitor is about to press.
    const button = await screen.findByRole("button", { name: "more" });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    await turns();
    expect(screen.getByTestId("a")).toHaveTextContent("false");
    act(() => button.click());
    expect(screen.getByTestId("a")).toHaveTextContent("true");
    expect(screen.queryByRole("button")).toBeNull();
    expect(sleeps).toEqual([RECHECK_MS, RECHECK_MS, RECHECK_MS]);
    // Never back to "Checking…", nor to an error, under a reader's hands.
    expect(phases.slice(phases.indexOf("ready"))).not.toContain("loading");
    expect(phases).not.toContain("error");
  });

  it("a page opened between two workers finds the new one by itself", async () => {
    const { pipeline } = READY_WORKER_STATUS;
    const { fetchMock } = setup([
      () =>
        Response.json({
          ...READY_WORKER_STATUS,
          pipeline: { ...pipeline, verdict: "configured" },
        }),
      ok,
    ]);
    render(<Probe id="a" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it("what this page does not read is taken without a word", async () => {
    const { fetchMock } = setup([
      () => Response.json({ ...READY_WORKER_STATUS, proving: true }),
      () => Response.json({ ...READY_WORKER_STATUS, htmlZip: true }),
    ]);
    const seen: { offered: boolean; proving: boolean }[] = [];
    function Page() {
      const { status, update } = useWorkerStatus();
      seen.push({ offered: !!update, proving: status?.proving === true });
      return <p>{String(status?.wordExportOptions)}</p>;
    }
    render(<Page />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await turns();
    expect(seen.at(-1)).toEqual({ offered: false, proving: false });
    expect(seen.some((s) => s.offered)).toBe(false);
  });

  it("an answer that says less takes nothing off an open page", async () => {
    const { pipeline } = READY_WORKER_STATUS;
    const answer = (over: object) => () =>
      Response.json({ ...READY_WORKER_STATUS, ...over });
    const { fetchMock } = setup([
      answer({ proving: true, htmlZip: true }),
      // Between two heartbeats, then the next worker, still proving.
      answer({ pipeline: { ...pipeline, verdict: "configured" } }),
      answer({ proving: true }),
      answer({ htmlZip: true }),
    ]);
    const seen: unknown[] = [];
    function Page() {
      const { status, update } = useWorkerStatus();
      seen.push(`${status?.htmlZip} ${status?.pipeline.verdict} ${!!update}`);
      return null;
    }
    render(<Page />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    await turns();
    expect([...new Set(seen)]).toEqual([
      "undefined undefined false",
      "true off false",
    ]);
  });

  it("the note of a new worker does not come and go between two heartbeats", async () => {
    const { pipeline } = READY_WORKER_STATUS;
    const { fetchMock } = setup([
      () => Response.json({ ...READY_WORKER_STATUS, proving: true }),
      () =>
        Response.json({
          ...READY_WORKER_STATUS,
          pipeline: { ...pipeline, verdict: "configured" },
        }),
      () => Response.json({ ...READY_WORKER_STATUS, proving: true }),
      ok,
    ]);
    const seen: unknown[] = [];
    function Page() {
      seen.push(useWorkerStatus().status?.proving);
      return null;
    }
    render(<Page />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    await turns();
    const each = seen.filter((value, i) => value !== seen[i - 1]);
    expect(each).toEqual([true, undefined]);
  });

  it("asks for an hour, slower after ten minutes, and then says nothing more is coming", async () => {
    const { fetchMock, sleeps } = setup([
      () => Response.json({ ...READY_WORKER_STATUS, proving: true }),
    ]);
    function Page() {
      const { status } = useWorkerStatus();
      return <p data-testid="p">{String(status?.proving)}</p>;
    }
    render(<Page />);
    await waitFor(() =>
      expect(screen.getByTestId("p")).toHaveTextContent("true"),
    );
    const all = RECHECKS + SLOW_RECHECKS;
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1 + all));
    await turns();
    expect(fetchMock).toHaveBeenCalledTimes(1 + all);
    expect(screen.getByTestId("p")).toHaveTextContent("undefined");
    expect(sleeps.slice(0, RECHECKS).every((ms) => ms === RECHECK_MS)).toBe(
      true,
    );
    expect(sleeps.slice(RECHECKS)).toEqual(
      Array.from({ length: SLOW_RECHECKS }, () => SLOW_RECHECK_MS),
    );
    // Longer than the eleven minutes the proofs once took beside steady jobs.
    expect(sleeps.reduce((sum, ms) => sum + ms, 0)).toBeGreaterThan(
      5 * 655_500,
    );

    const settled = setup([ok]);
    render(<Probe id="b" />);
    await turns();
    expect(settled.fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a check that still waits, and is no longer the page's, does not keep the next one from asking", async () => {
    // Test files share this module. One that left its page waiting kept the
    // six tests above from asking again, in whichever run put it first.
    const left = setup([
      () => Response.json({ ...READY_WORKER_STATUS, proving: true }),
    ]);
    let waits = 0;
    let wake = () => {};
    resetWorkerStatusForTests({
      now: () => 0,
      sleep: () => {
        waits++;
        return new Promise<void>((resolve) => (wake = resolve));
      },
    });
    const first = render(<Probe id="left" />);
    await waitFor(() => expect(waits).toBe(1));
    first.unmount();

    const { fetchMock } = setup([
      () => Response.json({ ...READY_WORKER_STATUS, proving: true }),
      () => Response.json({ ...READY_WORKER_STATUS, proving: true }),
      ok,
    ]);
    render(<Probe id="a" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    // And when the old one wakes, it asks nothing.
    wake();
    await turns();
    expect(left.fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("a 4xx other than 429 is answered at once, not retried", async () => {
    const { fetchMock } = setup([() => new Response("", { status: 404 })]);
    render(<Probe id="a" />);
    await waitFor(() =>
      expect(screen.getByTestId("a")).toHaveTextContent("error"),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
