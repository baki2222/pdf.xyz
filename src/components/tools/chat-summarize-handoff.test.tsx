// @vitest-environment jsdom
/**
 * Chat with PDF's one press to Summarize PDF (audit chat-with-pdf#6): the open
 * file is what the next page claims, and no request leaves the page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  __setHandoffStoreForTests,
  claimHandoff,
  handoffEntriesToFiles,
  HandoffStore,
  MemoryHandoffBackend,
} from "@/lib/handoff";
import { takeCarriedHandoff } from "@/lib/handoff/carry";
import { registerDirty, resetUnsavedForTests } from "@/lib/intent/unsaved";
import { getToolBySlug } from "@/lib/tools";
import { InToolPage } from "@/tests/in-tool-page";
import {
  CHAT_SUMMARIZE_LABEL,
  ChatSummarizeHandoff,
} from "./chat-summarize-handoff";
import { ChatWithPdfWorkerPanel } from "./chat-with-pdf-worker-panel";

const chat = getToolBySlug("chat-with-pdf")!;
const BYTES = new TextEncoder().encode("%PDF-1.7 the very file");
const pdf = () => new File([BYTES], "lease.pdf", { type: "application/pdf" });
const link = () =>
  screen.findByRole(
    "link",
    { name: CHAT_SUMMARIZE_LABEL },
    { timeout: 10_000 },
  );

function page(ui: React.ReactElement) {
  const push = vi.fn();
  render(
    <AppRouterContext.Provider
      value={{ push, replace: vi.fn(), prefetch: vi.fn() } as never}
    >
      <InToolPage tool={chat}>{ui}</InToolPage>
    </AppRouterContext.Provider>,
  );
  return push;
}

beforeEach(() => {
  // Unsaved work another file in the same worker left registered would make
  // the launch ask first.
  resetUnsavedForTests();
  __setHandoffStoreForTests(
    new HandoffStore({ backend: new MemoryHandoffBackend() }),
  );
  window.sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  resetUnsavedForTests();
  __setHandoffStoreForTests(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Chat with PDF sends the open PDF to Summarize PDF", () => {
  it(
    "from the real panel: a chosen file, one press, the same bytes claimed there",
    { timeout: 30_000 },
    async () => {
      const fetches: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          fetches.push(url);
          return new Response("{}", { status: 503 });
        }),
      );
      const push = page(<ChatWithPdfWorkerPanel tool={chat} />);
      expect(screen.queryByText(CHAT_SUMMARIZE_LABEL)).toBeNull();
      const input = await waitFor(() => {
        const el =
          document.querySelector<HTMLInputElement>('input[type="file"]');
        expect(el).not.toBeNull();
        return el!;
      });
      fireEvent.change(input, { target: { files: [pdf()] } });
      const press = await link();
      // Outside the chosen-file chip: the chip draws its children a second
      // time when its drop target's chunk arrives, and a press on the first
      // copy was lost (seen in full runs, 2026-12-23).
      expect(press.closest("[data-page-drop-target]")).toBeNull();
      fireEvent.click(press);
      await waitFor(() => expect(push).toHaveBeenCalled(), { timeout: 10_000 });
      expect(push.mock.calls[0]![0]).toBe("/tools/summarize-pdf");
      const id = takeCarriedHandoff("/tools/summarize-pdf");
      const claimed = await claimHandoff(id!);
      const files = handoffEntriesToFiles(claimed!.files);
      expect(files.map((f) => f.name)).toEqual(["lease.pdf"]);
      // Another realm's Uint8Array is never `toEqual` to this one's.
      expect([...new Uint8Array(await files[0]!.arrayBuffer())]).toEqual([
        ...BYTES,
      ]);
      expect(claimed!.origin).toEqual({
        kind: "opened",
        fromSlug: "chat-with-pdf",
      });
      expect(fetches.filter((url) => !url.includes("/status"))).toEqual([]);
    },
  );

  it("while a question is being answered the press does nothing", async () => {
    const push = page(<ChatSummarizeHandoff file={pdf()} busy />);
    const a = await link();
    expect(a).toHaveAttribute("aria-disabled", "true");
    expect(fireEvent.click(a)).toBe(false);
    expect(push).not.toHaveBeenCalled();
    expect(takeCarriedHandoff("/tools/summarize-pdf")).toBeNull();
  });

  it("unsaved work elsewhere on the page is asked about, and a no stays here", async () => {
    registerDirty("your signature in Sign PDF");
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    const push = page(<ChatSummarizeHandoff file={pdf()} busy={false} />);
    fireEvent.click(await link());
    await waitFor(() => expect(ask).toHaveBeenCalledOnce());
    expect(push).not.toHaveBeenCalled();
    expect(takeCarriedHandoff("/tools/summarize-pdf")).toBeNull();
  });

  it("a file that could not be stored stays here, and the page says so", async () => {
    __setHandoffStoreForTests({
      stash: () => Promise.reject(new Error("no storage")),
    } as unknown as HandoffStore);
    const push = page(<ChatSummarizeHandoff file={pdf()} busy={false} />);
    fireEvent.click(await link());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      /could not be carried over/,
    );
    expect(push).not.toHaveBeenCalled();
  });
});
