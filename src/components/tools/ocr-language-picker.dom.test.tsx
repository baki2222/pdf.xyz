// @vitest-environment jsdom
/**
 * The OCR language picker, and what it says when a language cannot be picked
 * (review of 2026-12-23): an older worker that lacks the reader's language,
 * and the tools that run OCR first, which leave out right-to-left ones.
 *
 * The browser's pick is asked for once per page and kept by the module, so
 * every case here loads its own copy of the picker, and of React with it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { OcrLanguage } from "@/lib/jobs/ocr";
import type { WorkerStatus } from "@/lib/workers/status";

let unmount = () => {};
afterEach(() => {
  unmount();
  vi.restoreAllMocks();
});

async function mount(
  browser: string[],
  packs: readonly string[] | "all",
  tool: "ocr-pdf" | "ocr-first" = "ocr-pdf",
) {
  vi.resetModules();
  vi.spyOn(navigator, "languages", "get").mockReturnValue(browser);
  const ui = await import("@testing-library/react");
  const ocr = await import("@/lib/jobs/ocr");
  const picker = await import("./ocr-language-picker");
  const status = {
    ocr: {
      available: true,
      languages: packs === "all" ? [...ocr.OCR_LANGUAGE_CODES] : packs,
    },
  } as unknown as WorkerStatus;
  const offered: readonly OcrLanguage[] =
    tool === "ocr-pdf"
      ? ocr.OCR_LANGUAGE_CODES
      : ocr.PDF_TO_WORD_OCR_LANGUAGE_CODES;
  function Panel() {
    return (
      <picker.OcrLanguagePicker
        choice={picker.useOcrLanguageChoice(status, offered)}
      />
    );
  }
  const view = ui.render(<Panel />);
  unmount = view.unmount;
  const text = () => view.container.textContent ?? "";
  return {
    waitFor: ui.waitFor,
    text,
    reason: () =>
      view.container.querySelector("[data-ocr-reason]")?.textContent ?? null,
    find: (value: string) =>
      ui.fireEvent.change(ui.screen.getByRole("searchbox"), {
        target: { value },
      }),
    press: (name: string) =>
      ui.fireEvent.click(ui.screen.getByRole("button", { name })),
  };
}

const OLD_WORKER = ["eng", "deu", "fra"];
const CHOSEN =
  "Chosen from your browser's languages. Change them if the page is printed in others.";
const GREYED = /greyed out languages are not installed on our OCR server/;

describe("a browser language the running worker lacks", () => {
  it("is named as missing, and English is not called the browser's choice", async () => {
    const p = await mount(["cs-CZ"], OLD_WORKER);
    await p.waitFor(() =>
      expect(p.reason()).toBe(
        "Not picked from your browser's languages: Czech. Our OCR server does not have Czech right now.",
      ),
    );
    expect(p.text()).toContain("Selected: English");
    // On the page and not only in a hover title, which a phone never shows.
    expect(p.text()).toMatch(GREYED);
    p.find("czech");
    expect(p.text()).toMatch(GREYED);
    p.find("german");
    expect(p.text()).not.toMatch(GREYED);
  });

  it("beside one it has: that one is the browser's choice, the other is named", async () => {
    const p = await mount(["de-DE", "cs-CZ"], OLD_WORKER);
    await p.waitFor(() => expect(p.reason()).toMatch(/: Czech\. Our/));
    expect(p.text()).toContain("Selected: German, English");
    expect(p.reason()).toContain(CHOSEN);
  });

  it("goes away once the reader picks for themselves", async () => {
    const p = await mount(["cs-CZ"], OLD_WORKER);
    await p.waitFor(() => expect(p.reason()).not.toBeNull());
    p.press("French");
    expect(p.text()).toContain("Selected: English, French");
    expect(p.reason()).toBeNull();
  });

  it("control: a worker that has it says neither", async () => {
    const p = await mount(["cs-CZ"], "all");
    await p.waitFor(() => expect(p.reason()).toBe(CHOSEN));
    expect(p.text()).toContain("Selected: Czech, English");
    p.find("cestina");
    await p.waitFor(() => expect(p.text()).not.toContain("No language"));
    expect(p.text()).not.toMatch(GREYED);
  });
});

describe("a right-to-left language in a tool that runs OCR first", () => {
  it.each([
    ["arabic", "Arabic"],
    ["اردو", "Urdu"],
    ["pashto", "Pashto"],
  ])("a search for %s says OCR PDF reads it", async (typed, label) => {
    const p = await mount(["en-US"], "all", "ocr-first");
    p.find(typed);
    await p.waitFor(() =>
      expect(p.text()).toContain(
        `OCR PDF reads ${label}. This tool does not: words written from right to left can come out of order here.`,
      ),
    );
    expect(p.text()).not.toContain("No language here matches");
  });

  it("a browser that reads Arabic is told the same without searching", async () => {
    const p = await mount(["ar"], "all", "ocr-first");
    await p.waitFor(() =>
      expect(p.reason()).toMatch(
        /^Not picked .*: Arabic\. OCR PDF reads Arabic\./,
      ),
    );
    expect(p.reason()).not.toContain("does not have");
  });

  it("OCR PDF is not named for a pack the worker lacks, nor for nonsense", async () => {
    const p = await mount(["en-US"], [...OLD_WORKER, "ara"], "ocr-first");
    // Arabic first: its sentence shows that the names have loaded, and
    // before that every search here ends in "No language here matches".
    p.find("arabic");
    await p.waitFor(() => expect(p.text()).toContain("OCR PDF reads Arabic."));
    p.find("pashto");
    expect(p.text()).toContain("No language here matches “pashto”.");
    p.find("klingon");
    expect(p.text()).toContain("No language here matches “klingon”.");
  });
});
