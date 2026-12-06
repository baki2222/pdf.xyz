// @vitest-environment jsdom
/**
 * Protect PDF's password hint (audit protect-pdf#5, 2026-12-06), through the
 * page's own panel: while a NEW password is typed, a plain line says whether
 * it is weak, fair or strong, in a polite live region. It never blocks Run,
 * Unlock never shows it, and the password it reads goes nowhere — the same
 * way the batch's sealing tests check it (`security-batch.dom.test.tsx`): a
 * canary password is typed and every request, analytics event, console call
 * and storage write is searched for it. The search has a positive control, so
 * a blind detector cannot report the strongest possible pass.
 */
import { InToolPage } from "@/tests/in-tool-page";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { getToolBySlug } from "@/lib/tools";
import {
  configureTelemetry,
  resetTelemetry,
  type RedactedEvent,
} from "@/lib/telemetry/track";
import { READY_WORKER_STATUS } from "@/tests/ready-worker-status";
import { canRunPdfSecurity } from "@/lib/workers/pdf-security-client";
import { PASSWORD_STRENGTH_HINT } from "@/lib/security/password-strength";
import { PdfSecurityWorkerPanel } from "./pdf-security-worker-panel";

/** Lazy chunks load cold in jsdom; 3 s, as the batch test's WAIT_MS. */
const WAIT_MS = 3_000;
const CANARY = "Qx-canary-5Lm8-correct-horse";

interface Wire {
  requests: string[];
  events: RedactedEvent[];
  storage: string[];
  console: string[];
}
let wire: Wire;
const originalSetItem = Storage.prototype.setItem;

/** Every place the canary could have gone, joined: a hit anywhere is a leak. */
function leaks(w: Wire, secret: string): string[] {
  return [
    ...w.requests,
    ...w.events.map((e) => JSON.stringify(e)),
    ...w.storage,
    ...w.console,
  ].filter((text) => text.includes(secret));
}

beforeEach(() => {
  wire = { requests: [], events: [], storage: [], console: [] };
  configureTelemetry((e) => wire.events.push(e));
  Storage.prototype.setItem = function (key: string, value: string) {
    wire.storage.push(`${key}=${value}`);
    return originalSetItem.call(this, key, value);
  };
  for (const level of ["log", "info", "warn", "error", "debug"] as const)
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      wire.console.push(args.map((a) => String(a)).join(" "));
    });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      wire.requests.push(
        `${init?.method ?? "GET"} ${String(input)} ${
          typeof init?.body === "string" ? init.body : ""
        }`,
      );
      return new Response(JSON.stringify(READY_WORKER_STATUS), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  vi.stubGlobal("navigator", {
    ...navigator,
    sendBeacon: (url: string, data?: unknown) => {
      wire.requests.push(`BEACON ${url} ${String(data ?? "")}`);
      return true;
    },
  });
});

afterEach(() => {
  cleanup();
  resetTelemetry();
  Storage.prototype.setItem = originalSetItem;
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(slug: "protect-pdf" | "unlock-pdf") {
  expect(canRunPdfSecurity(READY_WORKER_STATUS)).toBe(true);
  const tool = getToolBySlug(slug)!;
  render(
    <InToolPage tool={tool}>
      <PdfSecurityWorkerPanel tool={tool} />
    </InToolPage>,
  );
  return waitFor(
    () => {
      const el = document.getElementById(
        "pdf-security-password",
      ) as HTMLInputElement | null;
      if (!el) throw new Error("the form has not rendered");
      return el;
    },
    { timeout: WAIT_MS },
  );
}

const strengthLine = () =>
  document.getElementById("pdf-security-password-strength");

describe("Protect PDF says how strong a new password is (audit protect-pdf#5)", () => {
  it("POSITIVE CONTROL: the leak search finds a planted canary in each place it reads", () => {
    for (const key of ["requests", "storage", "console"] as const) {
      const planted: Wire = {
        requests: [],
        events: [],
        storage: [],
        console: [],
      };
      planted[key].push(`x ${CANARY} y`);
      expect(leaks(planted, CANARY), key).toHaveLength(1);
    }
    const planted: Wire = {
      requests: [],
      events: [],
      storage: [],
      console: [],
    };
    planted.events.push({ name: "x", props: { v: CANARY } } as never);
    expect(leaks(planted, CANARY)).toHaveLength(1);
  });

  it("a weak password, then a strong one, each named in a polite live region", async () => {
    const input = await open("protect-pdf");
    const line = strengthLine();
    // Present (empty) BEFORE anything is typed: a live region that arrives
    // already holding its text is not a change, and nothing is spoken.
    expect(line).not.toBeNull();
    expect(line!.getAttribute("aria-live")).toBe("polite");
    expect(line!.textContent).toBe("");

    fireEvent.change(input, { target: { value: "a" } });
    expect(line!.textContent).toBe(PASSWORD_STRENGTH_HINT.weak);

    fireEvent.change(input, { target: { value: "correct horse battery" } });
    expect(line!.textContent).toBe(PASSWORD_STRENGTH_HINT.strong);

    // It never blocks: a weak password is not why Run waits.
    fireEvent.change(input, { target: { value: "a" } });
    expect(document.body.textContent).not.toMatch(
      /too weak|stronger password first/i,
    );
  });

  it("the password it reads goes nowhere: no request, event, log or storage holds it", async () => {
    const input = await open("protect-pdf");
    const before = wire.requests.length;
    fireEvent.change(input, { target: { value: CANARY } });
    await waitFor(() => expect(strengthLine()!.textContent).not.toBe(""), {
      timeout: WAIT_MS,
    });
    // Typing makes no request at all; the hint is computed in the page.
    expect(wire.requests.length).toBe(before);
    expect(leaks(wire, CANARY)).toEqual([]);
    // Health: the panel did talk to the network (the status check), so the
    // request log is not empty for the wrong reason.
    expect(wire.requests.length).toBeGreaterThan(0);
  });

  it("Unlock asks for an existing password and shows no strength line", async () => {
    const input = await open("unlock-pdf");
    fireEvent.change(input, { target: { value: "a" } });
    expect(strengthLine()).toBeNull();
    for (const sentence of Object.values(PASSWORD_STRENGTH_HINT)) {
      expect(document.body.textContent).not.toContain(sentence);
    }
  });
});
