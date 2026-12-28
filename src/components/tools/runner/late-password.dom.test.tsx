// @vitest-environment jsdom
// @native-canvas
/**
 * A password that is still being checked when another PDF is chosen
 * (2026-12-26). The answer was about a file that is no longer the visitor's:
 * it opened that file over the new one, under the note that says it was opened
 * with its password. Now it is dropped, in each tool that has the field.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import * as signatures from "@/lib/pdf/digital-signatures";
import * as engine from "@/lib/pdf/engine";
import { DropLayer } from "@/components/intent/drop-layer";
import {
  activePageTarget,
  resetPageTargetsForTests,
} from "@/lib/intent/page-target";
import { getRunnerKind } from "@/lib/pdf/registry";
import {
  OWNER_PASSWORD_BUTTON,
  OWNER_PASSWORD_LABEL,
} from "@/lib/pdf/owner-password-copy";
import {
  AES256_NO_GRANT_FIXTURE,
  RESTRICTED_FIXTURE_DIR,
  readRestrictedFixture,
} from "@/tests/restricted-pdf-fixtures";
import { withAppRouter } from "@/tests/app-router";
import { runnerMounted } from "@/tests/runner-mounted";
import {
  GRAYSCALE_OPENED_NOTE,
  GRAYSCALE_PASSWORD_LABEL,
} from "./grayscale-password";
import { OWNER_OPENED_NOTE } from "./owner-password";
import { ToolRunner } from "./tool-runner";

const WAIT = { timeout: 20_000 };
const PLAIN = new Uint8Array(
  readFileSync(path.join(RESTRICTED_FIXTURE_DIR, "grant-base.pdf")),
);

// No page is looked at here, so the browser build is not needed.
vi.mock("pdfjs-dist", async () => import("pdfjs-dist/legacy/build/pdf.mjs"));

beforeEach(async () => {
  await import("pdfjs-dist/legacy/build/pdf.mjs");
  const worker: unknown = await import(
    // @ts-expect-error -- pdfjs-dist ships no type declarations for its worker.
    "pdfjs-dist/legacy/build/pdf.worker.mjs"
  );
  vi.stubGlobal("pdfjsWorker", worker);
});
afterEach(() => {
  cleanup();
  resetPageTargetsForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The locked file, whose bytes come at once while it is opened and then, for the password, when `arrive` is called. */
function lockedFile(name: string) {
  const file = new File(
    [readRestrictedFixture(AES256_NO_GRANT_FIXTURE.file) as BlobPart],
    name,
    { type: "application/pdf", lastModified: 1000 },
  );
  let hold = false;
  let arrive = () => {};
  const held = new Promise<void>((resolve) => (arrive = resolve));
  let asked = 0;
  const read = file.arrayBuffer.bind(file);
  Object.defineProperty(file, "arrayBuffer", {
    value: async () => {
      if (hold) {
        asked++;
        await held;
      }
      return read();
    },
  });
  return {
    file,
    holdNext: () => (hold = true),
    asked: () => asked,
    arrive: () => arrive(),
  };
}

function dropOnPage(file: File) {
  const dataTransfer = {
    types: ["Files"],
    files: [file],
    items: [{ kind: "file", type: file.type }],
    dropEffect: "none",
  };
  for (const type of ["dragenter", "dragover", "drop"]) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.assign(event, { dataTransfer });
    act(() => {
      document.body.dispatchEvent(event);
    });
  }
}

const TOOLS = [
  [
    "grayscale-pdf",
    GRAYSCALE_PASSWORD_LABEL,
    /^Open with password$/,
    GRAYSCALE_OPENED_NOTE,
  ],
  [
    "rotate-pdf",
    OWNER_PASSWORD_LABEL,
    OWNER_PASSWORD_BUTTON,
    OWNER_OPENED_NOTE["rotate-pdf"],
  ],
  [
    "extract-pages",
    OWNER_PASSWORD_LABEL,
    OWNER_PASSWORD_BUTTON,
    OWNER_OPENED_NOTE["extract-pages"],
  ],
  // Through `./owner-password-door`, which three more tools share.
  [
    "split-pdf",
    OWNER_PASSWORD_LABEL,
    OWNER_PASSWORD_BUTTON,
    OWNER_OPENED_NOTE["split-pdf"],
  ],
] as const;

describe.each(TOOLS)("%s", (slug, label, button, note) => {
  async function checking() {
    const { container } = render(
      withAppRouter(
        <>
          <ToolRunner kind={getRunnerKind(slug)!} slug={slug} />
          <DropLayer />
        </>,
      ),
    );
    await runnerMounted(container);
    const locked = lockedFile("contract.pdf");
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: { files: [locked.file] },
    });
    const field = await screen.findByLabelText(label, undefined, WAIT);
    locked.holdNext();
    fireEvent.change(field, {
      target: { value: AES256_NO_GRANT_FIXTURE.owner },
    });
    fireEvent.click(screen.getByRole("button", { name: button }));
    await waitFor(() => expect(locked.asked()).toBe(1), WAIT);
    return { container, locked };
  }

  it("a password checked late does not open its file over the next one", async () => {
    const { container, locked } = await checking();
    // The page takes it, as the drop zone or as the open editor (Rotate PDF).
    await waitFor(() => expect(activePageTarget()).not.toBeNull(), WAIT);
    dropOnPage(
      new File([PLAIN as BlobPart], "second.pdf", { type: "application/pdf" }),
    );
    const editor = () =>
      container.querySelector('[data-single-pdf-runner="loaded"]');
    await waitFor(
      () => expect(editor()?.textContent).toContain("second.pdf"),
      WAIT,
    );
    const second = editor();
    // Counting its signatures is the last thing done before a file is handed
    // over, so the answer is in once that was asked of the locked one too.
    const counted = vi.spyOn(signatures, "countDigitalSignatures");
    locked.arrive();
    await waitFor(() => expect(counted).toHaveBeenCalledTimes(1), WAIT);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByText(note)).toBeNull();
    expect(editor()).toBe(second);
  });

  it("CONTROL: with no other file, it opens", async () => {
    const { locked } = await checking();
    locked.arrive();
    await screen.findByText(note, undefined, WAIT);
  });
});

describe("merge-pdf", () => {
  /** A locked file in the list, its password being checked. */
  async function checking() {
    const { container } = render(
      withAppRouter(
        <ToolRunner kind={getRunnerKind("merge-pdf")!} slug="merge-pdf" />,
      ),
    );
    await runnerMounted(container);
    const locked = lockedFile("contract.pdf");
    const add = (files: File[]) =>
      fireEvent.change(container.querySelector('input[type="file"]')!, {
        target: { files },
      });
    add([locked.file]);
    const field = await screen.findByLabelText(
      OWNER_PASSWORD_LABEL,
      undefined,
      WAIT,
    );
    locked.holdNext();
    fireEvent.change(field, {
      target: { value: AES256_NO_GRANT_FIXTURE.owner },
    });
    fireEvent.click(
      screen.getByRole("button", { name: OWNER_PASSWORD_BUTTON }),
    );
    await waitFor(() => expect(locked.asked()).toBe(1), WAIT);
    return { locked, add };
  }
  const plain = () =>
    new File([PLAIN as BlobPart], "second.pdf", { type: "application/pdf" });
  const note = OWNER_OPENED_NOTE["merge-pdf"];

  it("a file dismissed while its password is checked is not added", async () => {
    const { locked } = await checking();
    const read = vi.spyOn(engine, "getPageRotations");
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    locked.arrive();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1), WAIT);
    await act(async () => {
      await read.mock.results[0]!.value;
    });
    expect(screen.queryByText(note)).toBeNull();
    expect(screen.queryByText(/contract\.pdf/)).toBeNull();
  });

  it("CONTROL: with another file added meanwhile, it is", async () => {
    // The list draws the refusal, and its field, afresh with the first file.
    const { locked, add } = await checking();
    add([plain()]);
    await screen.findByText("second.pdf", undefined, WAIT);
    locked.arrive();
    await screen.findByText(note, undefined, WAIT);
  });
});
