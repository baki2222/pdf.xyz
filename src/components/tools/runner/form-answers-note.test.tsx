// @vitest-environment jsdom
// @native-canvas
/**
 * PDF to Text and PDF to Markdown say when a form was filled in and its
 * answers are not in the file (sweep of 2026-12-28, reading-5): both left them
 * out without a word. A real form goes through each tool's own reader and its
 * own result panel.
 */
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { answeredFields } from "@/lib/pdf/form-answers";
import * as markdownReader from "@/lib/pdf/pdf-to-markdown-read";
import { extractTextWithOptions } from "@/lib/pdf/pdf-to-text-options";
import type { PdfTextReader } from "@/lib/pdf/text";
import { PdfToMarkdownEditor } from "./pdf-to-markdown-runner";
import { PdfToTextEditor } from "./pdf-to-text-runner";

const UI_TIMEOUT = 15_000;
const legacy: PdfTextReader = async () =>
  (await import("pdfjs-dist/legacy/build/pdf.mjs")) as unknown as Pick<
    typeof import("pdfjs-dist"),
    "getDocument"
  >;

// A spy and not `vi.mock`, for the reason pdf-to-markdown-runner.test.tsx has.
const readMarkdown = markdownReader.pdfToMarkdown;
const convert = vi
  .spyOn(markdownReader, "pdfToMarkdown")
  .mockImplementation((bytes, options) => readMarkdown(bytes, options, legacy));

afterEach(() => {
  cleanup();
});
afterAll(() => {
  convert.mockRestore();
});

interface FormPage {
  words?: string;
  /** An answer typed here, and a box ticked, or a form left empty. */
  filled: boolean;
}

/** A membership card: on each page a name field and a box, "Agree". */
async function card(pages: FormPage[]): Promise<Uint8Array<ArrayBuffer>> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const form = doc.getForm();
  pages.forEach(({ words, filled }, i) => {
    const page = doc.addPage([400, 300]);
    if (words) page.drawText(words, { x: 40, y: 200, size: 12, font });
    const name = form.createTextField(`name ${i}`);
    name.addToPage(page, { x: 150, y: 195, width: 180, height: 20 });
    const agree = form.createCheckBox(`agree ${i}`);
    agree.addToPage(page, { x: 150, y: 150, width: 14, height: 14 });
    form
      .createTextField(`left empty ${i}`)
      .addToPage(page, { x: 150, y: 100, width: 180, height: 20 });
    if (!filled) return;
    name.setText("Ingrid Solberg");
    agree.check();
  });
  return new Uint8Array(await doc.save());
}

const opened = (bytes: Uint8Array<ArrayBuffer>, pageCount: number) => ({
  file: new File([bytes], "card.pdf", { type: "application/pdf" }),
  bytes,
  pageCount,
  rotations: Array.from({ length: pageCount }, () => 0 as const),
  digitalSignatures: 0,
});

const tools = {
  "PDF to Text": (bytes: Uint8Array<ArrayBuffer>, pages?: string) => {
    const { container } = render(
      <PdfToTextEditor
        pdf={opened(bytes, 2)}
        onReset={() => {}}
        extract={(b, options) => extractTextWithOptions(b, options, legacy)}
      />,
    );
    if (pages)
      fireEvent.change(screen.getByLabelText(/^Pages/), {
        target: { value: pages },
      });
    fireEvent.click(screen.getByRole("button", { name: /^extract text$/i }));
    return container;
  },
  "PDF to Markdown": (bytes: Uint8Array<ArrayBuffer>) => {
    const { container } = render(
      <PdfToMarkdownEditor pdf={opened(bytes, 1)} onReset={() => {}} />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Create Markdown/ }));
    return container;
  },
};

const NOTE = /filled in on this form/;
const done = (title: RegExp) =>
  screen.findByText(title, undefined, { timeout: UI_TIMEOUT });

describe.each(Object.entries(tools))("%s and a filled form", (_, convertIt) => {
  it(
    "counts the answers it left out, and links to Flatten PDF",
    { timeout: 60_000 },
    async () => {
      const container = convertIt(
        await card([{ words: "Name", filled: true }]),
      );
      await done(/^(Text extracted|Markdown created)$/);
      // The control: the answer is not there, so there is something to say.
      expect(container.textContent).not.toContain("Ingrid");
      expect(screen.getByText(NOTE).textContent).toMatch(
        /^2 answers filled in on this form are not in the file\./,
      );
      expect(screen.getByRole("link", { name: /Flatten PDF/ })).toHaveAttribute(
        "href",
        "/tools/flatten-pdf",
      );
    },
  );

  it(
    "says it too when the page has nothing but answers",
    { timeout: 60_000 },
    async () => {
      convertIt(await card([{ filled: true }]));
      await done(/^No selectable text found$/);
      // No file was made, so the note does not speak of one.
      expect(screen.getByText(NOTE).textContent).toMatch(
        /^2 answers filled in on this form are not part of the page\./,
      );
      expect(
        screen.getByRole("link", { name: /Flatten PDF/ }),
      ).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /OCR PDF/ })).toBeInTheDocument();
    },
  );

  it("says nothing of an empty form", { timeout: 60_000 }, async () => {
    convertIt(await card([{ words: "Name", filled: false }]));
    await done(/^(Text extracted|Markdown created)$/);
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(screen.queryByRole("link", { name: /Flatten PDF/ })).toBeNull();
  });
});

it(
  "PDF to Text counts the answers of the pages it was asked for",
  { timeout: 60_000 },
  async () => {
    tools["PDF to Text"](
      await card([
        { words: "First", filled: true },
        { words: "Second", filled: false },
      ]),
      "2",
    );
    await done(/^Text extracted$/);
    expect(screen.queryByText(NOTE)).toBeNull();
  },
);

it("one field shown on two pages is one answer, and a radio group is one", () => {
  const field = (fieldName: string, fieldValue: unknown) => ({
    ...{ subtype: "Widget", fieldName, fieldValue },
  });
  const answered = answeredFields();
  answered.add([field("name", "Ingrid"), field("size", "M")]);
  answered.add([field("name", "Ingrid"), field("size", "M")]);
  expect(answered.count).toBe(2);
  answered.add([field("town", "Oslo")]);
  expect(answered.count).toBe(3);
});

it("a form PDF to Text cannot read costs the count, not the text", async () => {
  let asked = 0;
  const unreadable: PdfTextReader = async () => {
    const pdfjs = await legacy();
    const getDocument = ((params: Parameters<typeof pdfjs.getDocument>[0]) => {
      const task = pdfjs.getDocument(params);
      // Registered first, so the pages are changed before anybody has them.
      void task.promise.then((doc) => {
        const getPage = doc.getPage.bind(doc);
        doc.getPage = async (n) => {
          const page = await getPage(n);
          page.getAnnotations = () => {
            asked += 1;
            return Promise.reject(new Error("Invalid field"));
          };
          return page;
        };
      });
      return task;
    }) as typeof pdfjs.getDocument;
    return { getDocument };
  };
  const {
    text,
    formAnswers,
    unreadable: pages,
  } = await extractTextWithOptions(
    await card([{ words: "Name", filled: true }]),
    {},
    unreadable,
  );
  expect(asked).toBe(1);
  expect({ text, formAnswers, pages }).toEqual({
    text: "Name",
    formAnswers: 0,
    pages: [],
  });
});
