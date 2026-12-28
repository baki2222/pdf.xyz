// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PDFDocument, PDFHexString, PDFName, type PDFPage } from "pdf-lib";
import { resetAnnouncer } from "@/components/a11y/live-region";
import { BOOKLET_RUN_LABEL } from "@/lib/pdf/booklet";
import { nUpOneFile } from "../batch/n-up-batch";
import type { LoadedPdf } from "../use-single-pdf";
import { BookletEditor } from "./booklet-editor";
import { NUpEditor, N_UP_RUN_LABEL } from "./n-up-editor";

/**
 * 2026-12-28, finding organize-5: a highlight stored without a drawing of its
 * own is drawn by the reader, so it was gone from the sheets and the booklet,
 * and the result spoke only of links and form fields. It is named now.
 */
afterEach(() => {
  cleanup();
  resetAnnouncer();
});

const PRINT = 4;
const SCREEN_ONLY = 0;
const HIDDEN = 2;

function mark(
  page: PDFPage,
  Subtype: string,
  {
    F = PRINT,
    drawn = false,
    empty = false,
  }: { F?: number; drawn?: boolean; empty?: boolean } = {},
) {
  const { context } = page.doc;
  const drawing = context.register(
    context.flateStream("1 1 0 rg 0 0 100 20 re f", {
      Type: "XObject",
      Subtype: "Form",
      BBox: [0, 0, 100, 20],
    }),
  );
  page.node.addAnnot(
    context.register(
      context.obj({
        Type: "Annot",
        Subtype,
        Rect: [20, 20, 120, 40],
        QuadPoints: [20, 40, 120, 40, 20, 20, 120, 20],
        C: [1, 1, 0],
        F,
        ...(drawn ? { AP: { N: drawing } } : empty ? { AP: {} } : {}),
      }),
    ),
  );
}

async function pdf(marks: (first: PDFPage, second: PDFPage) => void) {
  const doc = await PDFDocument.create();
  const pages = [doc.addPage([300, 400]), doc.addPage([300, 400])] as const;
  for (const page of pages)
    page.drawRectangle({ x: 5, y: 5, width: 9, height: 9 });
  marks(...pages);
  const bytes = await doc.save();
  return {
    file: new File([bytes.slice()], "read.pdf", { type: "application/pdf" }),
    bytes,
    pageCount: 2,
    rotations: [0, 0] as LoadedPdf["rotations"],
    digitalSignatures: 0,
  };
}

const lost = (first: PDFPage, second: PDFPage) => {
  mark(first, "Highlight");
  mark(first, "Highlight");
  // Its entry for a drawing is there, and holds none.
  mark(second, "Highlight", { empty: true });
  mark(second, "Underline");
};
/** Nothing a printed page of the original would show, or shown as it is. */
const kept = (page: PDFPage) => {
  mark(page, "Highlight", { drawn: true });
  mark(page, "Highlight", { F: SCREEN_ONLY });
  mark(page, "Highlight", { F: PRINT | HIDDEN });
  mark(page, "Link");
  mark(page, "Popup");
  mark(page, "Widget");
  mark(page, "Widget", { empty: true });
};

describe.each([
  [
    "Multiple Pages per Sheet",
    NUpEditor,
    N_UP_RUN_LABEL,
    /^Not on the sheets: 3 highlights and 1 underline\./,
  ],
  [
    "PDF Booklet Maker",
    BookletEditor,
    BOOKLET_RUN_LABEL,
    /^Not in the booklet: 3 highlights and 1 underline\./,
  ],
] as const)("%s", (_, Editor, runLabel, said) => {
  async function result(marks: typeof lost) {
    render(<Editor pdf={await pdf(marks)} onReset={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: runLabel }));
    await screen.findByRole("button", { name: "Download PDF" });
  }

  it("names the marks that were left off, by kind and number", async () => {
    await result(lost);
    expect(screen.getByText(said).textContent).toMatch(
      /keep the original to show them\.$/,
    );
  });

  it("control: says nothing of marks that are drawn, hidden, or never print", async () => {
    await result(kept);
    expect(screen.queryByText(/^Not (?:on|in) the/)).toBeNull();
  });
});

it("a file in a batch says it on its row", async () => {
  const options = { perSheet: 2, sheet: "a4" } as const;
  const { file, bytes } = await pdf(lost);
  const row = await nUpOneFile({ file, bytes } as never, options);
  expect(row.note).toMatch(/^Not on the sheets: 3 highlights and 1 underline/);
  const { file: f, bytes: b } = await pdf(kept);
  expect(
    (await nUpOneFile({ file: f, bytes: b } as never, options)).note,
  ).toBeUndefined();
});

it("a file in a batch names the answer that could not be drawn, beside the marks", async () => {
  // Wave 14 together, 2026-12-28: the row said which marks were left off and
  // so read as the whole list, while an answer was missing too.
  const { file, bytes } = await pdf(lost);
  const doc = await PDFDocument.load(bytes);
  const answer = (name: string, text: string, y: number) => {
    const field = doc.getForm().createTextField(name);
    field.addToPage(doc.getPage(0), { x: 20, y, width: 200, height: 20 });
    field.acroField.dict.set(PDFName.of("V"), PDFHexString.fromText(text));
    for (const { dict } of field.acroField.getWidgets())
      dict.delete(PDFName.of("AP"));
  };
  answer("applicant", "\u0645\u0631\u062d\u0628\u0627", 300);
  answer("town", "Dhaka", 340);
  const { note } = await nUpOneFile(
    {
      file,
      bytes: await doc.save({ updateFieldAppearances: false }),
    } as never,
    { perSheet: 2, sheet: "a4" },
  );
  expect(note).toMatch(/3 highlights and 1 underline/);
  expect(note).toMatch(/Not on the sheets: the value of applicant\./);
  // Control: the answer that is on the sheets is not named.
  expect(note).not.toMatch(/town/);
});
