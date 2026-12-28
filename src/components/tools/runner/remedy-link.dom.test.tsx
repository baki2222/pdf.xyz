// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  __setHandoffStoreForTests,
  HandoffStore,
  MemoryHandoffBackend,
} from "@/lib/handoff";
import { resetUnsavedForTests } from "@/lib/intent/unsaved";
import { remedyFor } from "@/lib/pdf/remedies";
import { withAppRouter } from "@/tests/app-router";
import { CarryingRemedyLink } from "./remedy-link";
import { useUnsavedGuard } from "./use-unsaved-guard";

/**
 * The page's link guard asks about unsaved work at the press, and the launch,
 * which arrives on the same press, asked again (as `edit-pdf-link.tsx` did
 * until its attack, 2026-12-28): one press, one question.
 */

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  resetUnsavedForTests();
  __setHandoffStoreForTests(null);
});

function Page() {
  useUnsavedGuard(true, "your answers");
  const file = new File(["%PDF-1.7"], "form.pdf", { type: "application/pdf" });
  const remedy = remedyFor({ kind: "encrypted", file }, "edit-pdf")!;
  return <CarryingRemedyLink remedy={remedy} file={file} />;
}

it.each([
  ["Yes takes the file along", true],
  ["No keeps the page", false],
])("a remedy's link asks once about unsaved work: %s", async (_, agree) => {
  const backend = new MemoryHandoffBackend();
  const store = new HandoffStore({ backend });
  __setHandoffStoreForTests(store);
  const stash = vi.spyOn(backend, "put");
  const ask = vi.spyOn(window, "confirm").mockReturnValue(agree);
  render(withAppRouter(<Page />));
  const link = screen.getByRole("link");
  fireEvent.click(link);
  if (agree) {
    await waitFor(() => expect(stash).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(link.getAttribute("aria-busy")).toBeNull());
  } else {
    expect(link.getAttribute("aria-busy")).toBeNull();
    expect(stash).not.toHaveBeenCalled();
  }
  expect(ask).toHaveBeenCalledTimes(1);
});
