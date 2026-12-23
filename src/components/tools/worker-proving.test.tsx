// @vitest-environment jsdom
/**
 * A page opened in the minutes after a deploy, while the new worker still
 * proves what it can do (`lib/workers/daemon/warm-start.ts`): it says so, the
 * tool can be used, and an option comes when its proof does, with no reload.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { getToolBySlug } from "@/lib/tools";
import { InToolPage } from "@/tests/in-tool-page";
import { READY_WORKER_STATUS } from "@/tests/ready-worker-status";
import { HtmlRenderWorkerPanel } from "./html-render-worker-panel";
import { resetWorkerStatusForTests } from "./use-worker-status";

afterEach(() => {
  vi.unstubAllGlobals();
  resetWorkerStatusForTests();
});

const NOTE = /our server has just restarted/i;
const ADS = /hide common ads/i;

/** The page, over a worker whose next answers are these. */
function open(...answers: object[]) {
  let go = () => {};
  resetWorkerStatusForTests({
    sleep: () => new Promise((resolve) => (go = resolve)),
  });
  let n = 0;
  vi.stubGlobal("fetch", async () =>
    Response.json({
      ...READY_WORKER_STATUS,
      ...answers[Math.min(n++, answers.length - 1)],
    }),
  );
  const tool = getToolBySlug("webpage-to-pdf")!;
  render(
    <InToolPage tool={tool}>
      <HtmlRenderWorkerPanel tool={tool} />
    </InToolPage>,
  );
  return { later: () => go() };
}

describe("a page while the worker is still proving", () => {
  it("says so, offers nothing unproved, and fills in by itself", async () => {
    const page = open(
      { proving: true, htmlAdBlock: false },
      { htmlAdBlock: true },
    );
    expect(await screen.findByText(NOTE)).toHaveAttribute("role", "status");
    expect(screen.queryByText(ADS)).toBeNull();
    // Not the box of a tool that is not there.
    expect(screen.queryByText(/not enabled|unavailable/i)).toBeNull();
    page.later();
    expect(await screen.findByText(ADS)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(NOTE)).toBeNull());
  });

  it("control: a worker that has proved everything gets no note", async () => {
    open({ htmlAdBlock: true });
    expect(await screen.findByText(ADS)).toBeInTheDocument();
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});
