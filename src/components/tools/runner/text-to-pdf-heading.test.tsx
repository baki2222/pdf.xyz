// @vitest-environment jsdom
/**
 * Text to PDF's heading (audit text-to-pdf#6, 2026-12-06), from the box a
 * reader edits to the PDF the browser saves. Until now every page was headed
 * with the loaded file's name and the only way to change it was to rename
 * the file before loading it. Now a Heading box starts on the file's name, a
 * "Show heading on pages" switch can hide it, and whatever the box holds is
 * the PDF's Title property either way.
 *
 * Read back from the downloaded bytes: the Info dictionary's /Title, the
 * fonts the pages use (the heading is the only text set in Helvetica-Bold)
 * and the page content streams (pdf-lib writes standard-font text as hex
 * strings, so the heading's hex is searched for). `src/lib/pdf/
 * text-to-pdf-heading.test.ts` reads the same property through pdf.js.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  decodePDFRawStream,
} from "pdf-lib";
import { resetAnnouncer } from "@/components/a11y/live-region";
import { withAppRouter } from "@/tests/app-router";
import { TextToPdfRunner } from "./text-to-pdf-runner";
import {
  TEXT_HEADING_LABEL,
  TEXT_SHOW_HEADING_LABEL,
} from "./text-heading-copy";

const WAIT_MS = 10_000;

let saved: Blob[];

beforeEach(() => {
  window.localStorage.clear();
  saved = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    saved.push(blob as Blob);
    return `blob:text-${saved.length}`;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  resetAnnouncer();
  vi.restoreAllMocks();
});

/** Load `memo.txt` (two pages of text), as a reader drops a file. */
async function loadMemo(): Promise<void> {
  const { container } = render(withAppRouter(<TextToPdfRunner />));
  const text = Array.from({ length: 80 }, (_, i) => `Line ${i + 1}`).join("\n");
  fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: { files: [new File([text], "memo.txt", { type: "text/plain" })] },
  });
  await waitFor(
    () =>
      expect(
        screen.getByPlaceholderText<HTMLTextAreaElement>(/plain text here/)
          .value,
      ).toContain("Line 80"),
    { timeout: WAIT_MS },
  );
}

async function makePdf(): Promise<Uint8Array> {
  fireEvent.click(screen.getByRole("button", { name: /create pdf/i }));
  fireEvent.click(
    await screen.findByRole(
      "button",
      { name: "Download PDF" },
      { timeout: WAIT_MS },
    ),
  );
  await waitFor(() => expect(saved.length).toBeGreaterThan(0), {
    timeout: WAIT_MS,
  });
  return new Uint8Array(await saved.at(-1)!.arrayBuffer());
}

const hex = (s: string) =>
  [...s].map((c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");

/** /Title, the BaseFonts the pages use, and each page's decoded content. */
async function read(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const pages = doc.getPages().map((page) => {
    const fonts = page.node.Resources()!.lookup(PDFName.of("Font"), PDFDict);
    const baseFonts = fonts
      .keys()
      .map((k) => String(fonts.lookup(k, PDFDict).get(PDFName.of("BaseFont"))));
    const contents = page.node.Contents();
    const streams: PDFRawStream[] =
      contents instanceof PDFRawStream
        ? [contents]
        : contents instanceof PDFArray
          ? contents
              .asArray()
              .map((r) => doc.context.lookup(r))
              .filter((o): o is PDFRawStream => o instanceof PDFRawStream)
          : [];
    // Health: a page with no readable content would make absence vacuous.
    expect(streams.length).toBeGreaterThan(0);
    const content = streams
      .map((s) =>
        new TextDecoder("latin1").decode(decodePDFRawStream(s).decode()),
      )
      .join("\n")
      .toLowerCase();
    return { baseFonts, content };
  });
  return { title: doc.getTitle(), pages };
}

describe("Text to PDF · the Heading box and its switch", () => {
  it("starts on the file's name, and an edited heading is drawn on every page and is the Title", async () => {
    await loadMemo();
    const box = screen.getByRole<HTMLInputElement>("textbox", {
      name: TEXT_HEADING_LABEL,
    });
    expect(box.value).toBe("memo");
    fireEvent.change(box, { target: { value: "Quarterly memo" } });
    const { title, pages } = await read(await makePdf());
    expect(title).toBe("Quarterly memo");
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      expect(page.baseFonts).toContain("/Helvetica-Bold");
      expect(page.content).toContain(hex("Quarterly memo"));
    }
  }, 30_000);

  // Review 2026-12-06 (finding 3): a cleared box with the switch on printed
  // "Text document", a heading nobody typed, on every page and saved it as
  // the Title. A cleared heading now means no heading on the pages, and the
  // Title falls back to the file's name.
  it("a cleared heading draws nothing, and the Title falls back to the file's name", async () => {
    await loadMemo();
    fireEvent.change(
      screen.getByRole("textbox", { name: TEXT_HEADING_LABEL }),
      { target: { value: "   " } },
    );
    expect(
      screen.getByRole<HTMLInputElement>("checkbox", {
        name: TEXT_SHOW_HEADING_LABEL,
      }).checked,
    ).toBe(true);
    const { title, pages } = await read(await makePdf());
    expect(title).toBe("memo");
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      expect(page.baseFonts).not.toContain("/Helvetica-Bold");
      expect(page.content).not.toContain(hex("Text document"));
      expect(page.content).not.toContain(hex("memo"));
      // Health: the body is still there, so absence is not an empty page.
      expect(page.content).toContain(hex("Line "));
    }
  }, 30_000);

  it("switched off: no page draws the heading, and the Title is still the edited heading", async () => {
    await loadMemo();
    fireEvent.change(
      screen.getByRole("textbox", { name: TEXT_HEADING_LABEL }),
      {
        target: { value: "Quarterly memo" },
      },
    );
    const show = screen.getByRole<HTMLInputElement>("checkbox", {
      // The copy module names it: the panel's literal must match.
      name: TEXT_SHOW_HEADING_LABEL,
    });
    expect(show.checked).toBe(true);
    fireEvent.click(show);
    expect(show.checked).toBe(false);
    const { title, pages } = await read(await makePdf());
    expect(title).toBe("Quarterly memo");
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      expect(page.baseFonts).not.toContain("/Helvetica-Bold");
      expect(page.content).not.toContain(hex("Quarterly memo"));
      // Health: the body is still there, so absence is not an empty page.
      expect(page.content).toContain(hex("Line "));
    }
  }, 30_000);
});
