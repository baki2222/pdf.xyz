// @vitest-environment jsdom
/**
 * SHARE ON A PHONE (audit platform#8), driven through the two places every
 * result with a file passes: `ResultPanel` (the in-browser tools) and
 * `RunEnding`, which the worker card (`ResultCard`), Compress PDF and the
 * batches draw.
 *
 *  - offered beside Download only on a touch screen whose browser shares this
 *    very kind of file, and nothing is drawn anywhere else;
 *  - on Chromium, not for a file its share service refuses although
 *    `canShare` says yes (measured on Chrome 159, 2026-12-26: a .docx gave
 *    `canShare` true, then "NotAllowedError: Permission denied");
 *  - the press hands over the output's own bytes, name and bare type, inside
 *    the press, and no request leaves the page;
 *  - closing the sheet says nothing; a refused share says what to do.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { resetUnsavedForTests } from "@/lib/intent/unsaved";
import type { OutputFile, RunOutput } from "@/lib/intent/run-output";
import {
  NO_ADJUST,
  NO_OUTPUT,
  ResultCard,
  ResultPanel,
  outputFile,
  textOutputFile,
  warmEnding,
} from "@/components/tools/runner/runner-kit";

const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]);
const DOCX =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const pdf = (name = "merged.pdf") => outputFile(PDF.slice(), name);

const share = vi.fn<(data: { files: File[] }) => Promise<void>>();
const canShare = vi.fn<(data: { files: File[] }) => boolean>();

/** Define `value` on navigator, or take the name away for `undefined`. */
function onNavigator(name: string, value: unknown) {
  if (value === undefined) Reflect.deleteProperty(navigator, name);
  else Object.defineProperty(navigator, name, { value, configurable: true });
}

function device({
  touch = true,
  shares = true,
  chromium = false,
}: { touch?: boolean; shares?: boolean; chromium?: boolean } = {}) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: touch && query === "(pointer: coarse)",
    addEventListener() {},
    removeEventListener() {},
  }));
  onNavigator("canShare", shares ? canShare : undefined);
  onNavigator("share", shares ? share : undefined);
  onNavigator("userAgentData", chromium ? {} : undefined);
  canShare.mockReturnValue(true);
  share.mockResolvedValue(undefined);
}

const panel = (output: RunOutput) => (
  <ResultPanel
    title="PDFs merged"
    onReset={() => {}}
    output={output}
    onAdjust={NO_ADJUST("nothing to set here")}
  >
    <button type="button">Download</button>
  </ResultPanel>
);
const card = (output: RunOutput) => (
  <ResultCard announce="Your file is ready." output={output}>
    <button type="button">Download</button>
  </ResultCard>
);
const button = () => screen.queryByRole("button", { name: /^Share/ });
const press = () => act(async () => void fireEvent.click(button()!));

// The ending is here before a result is drawn, as `endingReady` sees to it.
beforeAll(async () => void (await warmEnding()));
afterEach(() => {
  cleanup();
  resetUnsavedForTests();
  for (const name of ["canShare", "share", "userAgentData"])
    onNavigator(name, undefined);
  share.mockReset();
  canShare.mockReset();
  vi.unstubAllGlobals();
});

describe.each<[string, (output: RunOutput) => ReactElement]>([
  ["an in-browser result", panel],
  ["a server result", card],
])("Share on %s", (_, result) => {
  it("stands right after Download and hands over the made file", async () => {
    device();
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    render(result(pdf()));
    expect(
      screen
        .getAllByRole("button")
        .slice(0, 2)
        .map((b) => b.textContent),
    ).toEqual(["Download", "Share"]);
    await press();
    expect(share).toHaveBeenCalledTimes(1);
    const [file] = share.mock.calls[0]![0].files;
    expect([file!.name, file!.type]).toEqual(["merged.pdf", "application/pdf"]);
    expect(file!.size).toBe(PDF.byteLength);
    expect(fetched).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["a mouse is the pointer", { touch: false }],
    ["the browser cannot share", { shares: false }],
  ])("draws nothing where %s", (_why, options) => {
    device(options);
    const { container } = render(result(pdf()));
    expect(button()).toBeNull();
    const without = container.innerHTML;
    // Control: the same result on a phone is a different page.
    cleanup();
    device();
    expect(render(result(pdf())).container.innerHTML).not.toBe(without);
    expect(button()).not.toBeNull();
  });
});

it("a canShare that throws costs the Share button, never the result", () => {
  device();
  canShare.mockImplementation(() => {
    throw new TypeError("Illegal invocation");
  });
  render(panel(pdf()));
  expect(canShare).toHaveBeenCalled();
  expect(button()).toBeNull();
  expect(screen.getByRole("button", { name: "Download" })).toBeTruthy();
});

it("a result that outwaited its ending gets Share under the Download row, never inside it", async () => {
  device();
  // A kit whose ending has not come yet: a fresh copy of the module.
  vi.resetModules();
  const kit = await import("@/components/tools/runner/runner-kit");
  render(
    <kit.ResultPanel
      title="PDFs merged"
      onReset={() => {}}
      output={kit.outputFile(PDF.slice(), "merged.pdf")}
      onAdjust={() => {}}
    >
      <button type="button">Download</button>
    </kit.ResultPanel>,
  );
  expect(button(), "health: the ending was already here").toBeNull();
  await act(async () => void (await kit.warmEnding()));
  const row = screen.getByRole("button", { name: "Download" }).parentElement!;
  expect(row.contains(button())).toBe(false);
  expect(
    row.compareDocumentPosition(button()!) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  // Control: on time, it is in the row.
  cleanup();
  render(panel(pdf()));
  expect(
    screen
      .getByRole("button", { name: "Download" })
      .parentElement!.contains(button()),
  ).toBe(true);
});

describe("what is offered", () => {
  it("asks the browser about this file's name and type, without copying its bytes", () => {
    device();
    const made = vi.fn();
    const big: OutputFile = {
      name: "report.docx",
      type: DOCX,
      size: 90 * 1024 * 1024,
      bytes: async () => new Uint8Array(),
      file: made,
    };
    canShare.mockReturnValue(false);
    render(card(big));
    const [asked] = canShare.mock.calls[0]![0].files;
    expect([asked!.name, asked!.type]).toEqual(["report.docx", DOCX]);
    expect(button()).toBeNull();
    expect(made).not.toHaveBeenCalled();
  });

  it("is not offered for a run that wrote no file, or for no files", () => {
    device();
    render(panel([]));
    expect(button()).toBeNull();
    cleanup();
    render(
      <ResultPanel
        title="No text"
        onReset={() => {}}
        output={NO_OUTPUT("nothing was written")}
        onAdjust={NO_ADJUST("nothing to set here")}
      >
        <span />
      </ResultPanel>,
    );
    expect(button()).toBeNull();
  });

  const sized = (name: string, size: number): OutputFile => ({
    ...pdf(name),
    name,
    size,
  });
  const MB = 1024 * 1024;
  it.each<[string, boolean, RunOutput]>([
    ["a PDF", true, sized("a.pdf", MB)],
    ["a picture", true, sized("a.JPG", MB)],
    ["a text file", true, sized("a.txt", MB)],
    ["a Word file", false, sized("a.docx", MB)],
    ["a ZIP", false, sized("a.zip", MB)],
    ["a PDF beside a ZIP", false, [sized("a.pdf", 1), sized("a.zip", 1)]],
    ["50 MB", true, sized("a.pdf", 50 * MB)],
    ["over 50 MB", false, sized("a.pdf", 50 * MB + 1)],
    ["ten files", true, Array.from({ length: 10 }, () => sized("a.pdf", 1))],
    ["eleven", false, Array.from({ length: 11 }, () => sized("a.pdf", 1))],
  ])("Chromium, %s: offered %s", (_, offered, output) => {
    device({ chromium: true });
    render(card(output));
    expect(button() !== null).toBe(offered);
    // Control: a browser without that list is taken at its word.
    cleanup();
    device();
    render(card(output));
    expect(button()).not.toBeNull();
  });
});

describe("the press", () => {
  it("calls the browser inside the press, before anything is awaited", () => {
    device();
    render(panel(pdf()));
    fireEvent.click(button()!);
    expect(share).toHaveBeenCalledTimes(1);
  });

  it("shares every file, and says how many", async () => {
    device();
    render(card([pdf("a.pdf"), pdf("b.pdf")]));
    expect(button()!.textContent).toBe("Share 2 files");
    await press();
    expect(share.mock.calls[0]![0].files.map((f) => f.name)).toEqual([
      "a.pdf",
      "b.pdf",
    ]);
  });

  it("gives a text file its bare type: a phone's apps are matched on it", async () => {
    device();
    render(panel(textOutputFile({}, "নমস্কার", "notes.txt")));
    await press();
    const [file] = share.mock.calls[0]![0].files;
    expect(file!.type).toBe("text/plain");
    expect(file!.size).toBe(new TextEncoder().encode("নমস্কার").byteLength);
  });

  it.each(["AbortError", "InvalidStateError"])(
    "%s (closed, or already open) is not a failure",
    async (name) => {
      device();
      share.mockRejectedValue(new DOMException("x", name));
      render(panel(pdf()));
      button()!.focus();
      await press();
      expect(share).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(document.activeElement).toBe(button());
    },
  );

  it("a refused share says so, once, and not on the next result", async () => {
    device();
    share.mockRejectedValue(new DOMException("x", "NotAllowedError"));
    const first = pdf();
    const { rerender } = render(card(first));
    await press();
    expect(screen.getByRole("alert").textContent).toBe(
      "Your device didn't share this. Download it, then send it from your device's files.",
    );
    rerender(card(pdf("other.pdf")));
    expect(screen.queryByRole("alert")).toBeNull();
    // A press that works clears it.
    rerender(card(first));
    expect(screen.getByRole("alert")).toBeTruthy();
    share.mockResolvedValue(undefined);
    await press();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a browser that refuses the real file is not asked to share it", async () => {
    device();
    render(card(pdf()));
    canShare.mockReturnValue(false);
    fireEvent.click(button()!);
    await act(async () => {});
    expect(share).not.toHaveBeenCalled();
  });
});
