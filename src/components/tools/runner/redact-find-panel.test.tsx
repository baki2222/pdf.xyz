// @vitest-environment jsdom
// @native-canvas
/**
 * Redact PDF's find panel, judged on what a person reads.
 *
 * Audit #13 (2026-11-06) gave `readRedactText` a `notSearched` report and
 * `detectPersonalData` a `capped` flag, both tested in the library. The
 * review found nothing checked that the PANEL shows them: removing the
 * `<NotSearchedNote>` line or the capped branch failed no test. Here the panel
 * reads a real PDF (no module is mocked) and the text on screen is asserted.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PDFDocument, PDFName, PDFString, StandardFonts } from "pdf-lib";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_FOUND } from "@/lib/pdf/redact-categories";
import type { FoundText } from "@/lib/pdf/redact-find";
import { pageOf, says } from "@/tests/named-letters-page";
import { RedactFindPanel } from "./redact-find-panel";

afterEach(cleanup);

/** What the panel handed up to the runner, per test. */
let handed: FoundText[] = [];
afterEach(() => {
  handed = [];
});

function renderPanel(bytes: Uint8Array) {
  return render(
    <RedactFindPanel
      bytes={bytes}
      found={[]}
      chosen={new Set()}
      onFound={(matches) => handed.push(...matches)}
      onToggle={() => {}}
      onToggleAll={() => {}}
      onClear={() => {}}
    />,
  );
}

describe("RedactFindPanel says what Find and Detect could not see", () => {
  // INVERTED 2026-11-29 (audit redact-pdf#3), history kept. This test was
  // "names the pages with filled form fields and with comments" and read
  // "No matches for “John Roe”" plus the note telling the user to cover the
  // field and the comment by hand. Both are searched now: the review list
  // shows each match and where it is, and no such note is shown.
  it("lists the name found in a filled form field and in a comment", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (const line of ["First page text", "Second page text"]) {
      doc.addPage([595, 842]).drawText(line, { x: 56, y: 780, size: 12, font });
    }
    const field = doc.getForm().createTextField("guardian");
    field.setText("Guardian John Roe");
    field.addToPage(doc.getPage(1), { x: 56, y: 100, width: 200, height: 20 });
    doc.getPage(0).node.set(
      PDFName.of("Annots"),
      doc.context.obj([
        doc.context.register(
          doc.context.obj({
            Type: "Annot",
            Subtype: "Text",
            Rect: [400, 40, 420, 60],
            Contents: PDFString.of("Call John Roe back"),
          }),
        ),
      ]),
    );
    renderPanel(await doc.save());
    fireEvent.change(screen.getByLabelText("Search the text"), {
      target: { value: "John Roe" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Find$/ }));
    // The panel hands its finds up; the list itself is the runner's, so the
    // status line and what was handed up are read here.
    expect(
      await screen.findByText(
        /2 matches for “John Roe” added/,
        {},
        { timeout: 15000 },
      ),
    ).toBeTruthy();
    expect(handed.map((f) => [f.page, f.source])).toEqual([
      [1, { kind: "comment", subtype: "Text" }],
      [2, { kind: "field", name: "guardian" }],
    ]);
    expect(screen.queryByText(/could not place on the page/)).toBeNull();
  }, 30000);

  it("a plain PDF gets no such note (the note is not always there)", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    doc
      .addPage([595, 842])
      .drawText("Plain", { x: 56, y: 780, size: 12, font });
    renderPanel(await doc.save());
    fireEvent.change(screen.getByLabelText("Search the text"), {
      target: { value: "Plain" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Find$/ }));
    expect(
      await screen.findByText(/1 match for “Plain”/, {}, { timeout: 15000 }),
    ).toBeTruthy();
    expect(screen.queryByText(/could not place on the page/)).toBeNull();
  }, 30000);

  /**
   * 2026-12-26. A joined letter that the file has no text for was a silence:
   * "No matches", with the word on the page.
   */
  describe("letters without a name", () => {
    const NOTE = /Look for such words yourself/;
    /** Said aloud too: without the role a screen reader heard only the count. */
    const note = () =>
      screen
        .getAllByRole("status")
        .map((el) => el.textContent!)
        .find((text) => NOTE.test(text));
    const press = async (bytes: Uint8Array, name: RegExp, query?: string) => {
      renderPanel(bytes);
      if (query)
        fireEvent.change(screen.getByLabelText("Search the text"), {
          target: { value: query },
        });
      fireEvent.click(screen.getByRole("button", { name }));
      await screen.findByText(
        query ? /match(es)? for/ : /found|Nothing/i,
        {},
        { timeout: 15000 },
      );
    };
    const unread = () => pageOf("BT /F 20 Tf 20 50 Td (Report mxx x im) Tj ET");
    const said =
      "3 marks on page 1 have no letter stored in this file, so Find and Detect cannot read the words they are in. At least 1 word on page 1 has a vowel sign stored before its letter, so Find can miss it. Look for such words yourself and cover them with areas by position below.";

    it("are counted after a Find that found something on that page", async () => {
      await press(await unread(), /^Find$/, "Report");
      expect(handed).toHaveLength(1);
      expect(note()).toBe(said);
    }, 30000);

    it("and after Detect", async () => {
      await press(await unread(), /^Detect$/);
      expect(note()).toBe(said);
    }, 30000);

    it("one mark, and several words", async () => {
      await press(
        await pageOf("BT /F 20 Tf 20 50 Td (x im il) Tj ET"),
        /^Detect$/,
      );
      expect(note()).toBe(
        "1 mark on page 1 has no letter stored in this file, so Find and Detect cannot read the word it is in. At least 2 words on page 1 have a vowel sign stored before its letter, so Find can miss them. Look for such words yourself and cover them with areas by position below.",
      );
    }, 30000);

    it("a page whose file names them has no such note, and the word is found", async () => {
      const bytes = await pageOf(
        `BT /F 20 Tf 20 50 Td (mu) Tj ${says("ল্য")} (x) Tj EMC ET`,
      );
      await press(bytes, /^Find$/, "মূল্য");
      expect(handed.map((f) => f.text)).toEqual(["মূল্য"]);
      expect(screen.queryByText(NOTE)).toBeNull();
    }, 30000);
  });

  it("Detect says when it stopped at the cap, and on which page", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const perPage = 10;
    const pages = Math.ceil((MAX_FOUND + 100) / perPage);
    for (let p = 0; p < pages; p++) {
      const page = doc.addPage([595, 842]);
      for (let i = 0; i < perPage; i++) {
        page.drawText(`person${p}x${i}@mail.test`, {
          x: 56,
          y: 780 - i * 24,
          size: 12,
          font,
        });
      }
    }
    renderPanel(await doc.save());
    fireEvent.click(screen.getByRole("button", { name: /^Detect$/ }));
    const status = await screen.findByText(
      /items found/,
      {},
      { timeout: 25000 },
    );
    expect(status.textContent).toBe(
      `More than ${MAX_FOUND} items found. Detect stopped at the first ${MAX_FOUND} (up to page ${MAX_FOUND / perPage}) and added them to the list below. Find more lists the ones after them.`,
    );
  }, 60000);
});
