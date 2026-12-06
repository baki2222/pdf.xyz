// @vitest-environment jsdom
// @native-canvas
import { afterEach, describe, expect, it } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { PDFDocument } from "pdf-lib";
import { resetAnnouncer } from "@/components/a11y/live-region";
import { countDigitalSignatures } from "@/lib/pdf/digital-signatures";
import { SPLIT_MODE_LABEL } from "@/lib/pdf/offered-kinds";
import {
  SPLIT_SIZE_LABEL,
  SPLIT_SIZE_MIN_MB,
  SPLIT_SIZE_STEP_MB,
} from "@/lib/pdf/split-size";
import { SplitEditor } from "./split-runner";

afterEach(() => {
  cleanup();
  resetAnnouncer();
});

async function pdfWithPages(count: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < count; i++) doc.addPage([300, 400]);
  return doc.save();
}

function loaded(bytes: Uint8Array, name: string, pageCount: number) {
  return {
    file: new File([new Uint8Array(bytes)], name, { type: "application/pdf" }),
    bytes,
    pageCount,
    rotations: Array.from({ length: pageCount }, () => 0 as const),
    digitalSignatures: countDigitalSignatures(bytes),
  };
}

/**
 * Audit #22 (2026-11-06): the "Pages per file" field coerced an empty value
 * back to 1 on every keystroke, so a person who pressed Backspace and typed 5
 * got 15 — and a split into far fewer files than they asked for. Typing is
 * simulated the way a browser reports it: each change carries the whole field.
 */
describe("Split PDF · Every N pages field", () => {
  it("can be cleared and retyped: Backspace then 5 means 5 pages per file", async () => {
    const source = await pdfWithPages(30);
    render(
      <SplitEditor pdf={loaded(source, "deck.pdf", 30)} onReset={() => {}} />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: SPLIT_MODE_LABEL.everyN }),
    );
    const input = screen.getByRole("spinbutton", {
      name: /pages per file/i,
    }) as HTMLInputElement;
    expect(input.value).toBe("1");

    fireEvent.change(input, { target: { value: "" } });
    expect(input.value).toBe("");
    // An empty field names no split, so nothing runs on a guess.
    expect(screen.getByRole("button", { name: /split into/i })).toHaveAttribute(
      "aria-disabled",
      "true",
    );

    fireEvent.change(input, { target: { value: `${input.value}5` } });
    expect(input.value).toBe("5");
    expect(
      screen.getByRole("button", { name: /split into 6 files/i }),
    ).not.toHaveAttribute("aria-disabled");
  });

  it("refuses a value that names no split instead of guessing one", async () => {
    const source = await pdfWithPages(30);
    render(
      <SplitEditor pdf={loaded(source, "deck.pdf", 30)} onReset={() => {}} />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: SPLIT_MODE_LABEL.everyN }),
    );
    const input = screen.getByRole("spinbutton", { name: /pages per file/i });
    fireEvent.change(input, { target: { value: "0" } });
    expect(screen.getByText(/whole number of pages/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /split into/i })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});

/**
 * Audit #46 (2026-11-06): the parts a person downloads carried the source
 * name raw, ':' and '?' included, while the ZIP itself was sanitised.
 */
describe("Split PDF · part names", () => {
  it("lists each part under a name every file system can hold", async () => {
    const source = await pdfWithPages(3);
    render(
      <SplitEditor
        pdf={loaded(source, "Q3: plan?.pdf", 3)}
        onReset={() => {}}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: SPLIT_MODE_LABEL.perPage }),
    );
    expect(screen.getByText("Q3 plan-1-page-1.pdf")).toBeInTheDocument();
    // The header still names the source as it is; no PART carries it raw.
    expect(screen.queryByText(/^Q3: plan\?-/)).toBeNull();
  });
});

/**
 * Audit split-pdf#6 (2026-11-07): no way to separate a duplex scan's fronts
 * from its backs short of typing "1, 3, 5, …" with Merge ticked. The
 * "odd and even pages" mode makes two files in one press: pages 1, 3, 5 …
 * and pages 2, 4, 6 ….
 */
describe("Split PDF · odd and even pages", () => {
  it("previews two files, the odd pages and the even pages, and splits into them", async () => {
    const label = SPLIT_MODE_LABEL.oddEven;
    // Health: the mode exists by its label, so the click below is real.
    expect(label).toBeTruthy();
    const source = await pdfWithPages(5);
    render(
      <SplitEditor pdf={loaded(source, "scan.pdf", 5)} onReset={() => {}} />,
    );
    fireEvent.click(screen.getByRole("button", { name: label }));
    const odd = screen.getByText("scan-odd-pages.pdf").closest("li")!;
    const even = screen.getByText("scan-even-pages.pdf").closest("li")!;
    expect(odd).toHaveTextContent("3 pages");
    expect(even).toHaveTextContent("2 pages");
    fireEvent.click(
      screen.getByRole("button", { name: /split into 2 files/i }),
    );
    expect(
      await screen.findByText(/2 files created/, undefined, {
        timeout: 10_000,
      }),
    ).toBeInTheDocument();
  });

  it("a one-page PDF has no even pages: one file, said plainly", async () => {
    const source = await pdfWithPages(1);
    render(
      <SplitEditor pdf={loaded(source, "one.pdf", 1)} onReset={() => {}} />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: SPLIT_MODE_LABEL.oddEven }),
    );
    expect(screen.getByText("one-odd-pages.pdf")).toBeInTheDocument();
    expect(screen.queryByText("one-even-pages.pdf")).toBeNull();
  });
});

/**
 * Audit split-pdf#5 (2026-11-07): By bookmarks showed each part's bookmark
 * title in the preview, then downloaded it as <name>-03-pages-41-80.pdf, so
 * a report split into chapters had to be renamed file by file. Each file is
 * now named after its bookmark unless "Name each file after its bookmark" is
 * unticked.
 */
describe("Split PDF · By bookmarks names files after their bookmarks", () => {
  async function bookmarked(): Promise<Uint8Array> {
    const { PDFName, PDFString, PDFNumber } = await import("pdf-lib");
    const doc = await PDFDocument.create();
    for (let i = 0; i < 5; i++) doc.addPage([300, 400]);
    const ctx = doc.context;
    const outlines = ctx.nextRef();
    const starts = [1, 3];
    const refs = starts.map(() => ctx.nextRef());
    starts.forEach((start, i) => {
      ctx.assign(
        refs[i]!,
        ctx.obj({
          Title: PDFString.of(i === 0 ? "Chapter: One?" : "Appendix"),
          Parent: outlines,
          Dest: ctx.obj([doc.getPage(start).ref, PDFName.of("Fit")]),
          ...(i > 0 ? { Prev: refs[i - 1] } : {}),
          ...(i < starts.length - 1 ? { Next: refs[i + 1] } : {}),
        }),
      );
    });
    ctx.assign(
      outlines,
      ctx.obj({
        Type: PDFName.of("Outlines"),
        First: refs[0],
        Last: refs[refs.length - 1],
        Count: PDFNumber.of(starts.length),
      }),
    );
    doc.catalog.set(PDFName.of("Outlines"), outlines);
    return doc.save();
  }

  it("previews each bookmarked part under its title, and the box turns it off", async () => {
    const source = await bookmarked();
    render(
      <SplitEditor pdf={loaded(source, "report.pdf", 5)} onReset={() => {}} />,
    );
    const mode = screen.getByRole("button", {
      name: SPLIT_MODE_LABEL.bookmarks,
    });
    fireEvent.click(mode);
    // Health: the outline was read (the preview shows the bookmark label).
    expect(
      await screen.findByText("Appendix", undefined, { timeout: 5_000 }),
    ).toBeInTheDocument();
    expect(
      await screen.findByText("report-3-Appendix.pdf", undefined, {
        timeout: 5_000,
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("report-2-Chapter One.pdf")).toBeInTheDocument();
    // Pages before the first bookmark have no title: the page span stays.
    expect(screen.getByText("report-1-page-1.pdf")).toBeInTheDocument();
    const box = screen.getByRole("checkbox", {
      name: /name each file after its bookmark/i,
    });
    expect(box).toBeChecked();
    fireEvent.click(box);
    expect(screen.getByText("report-3-pages-4-5.pdf")).toBeInTheDocument();
    expect(screen.queryByText("report-3-Appendix.pdf")).toBeNull();
  }, 20_000);
});

/**
 * Audit split-pdf#7 (2026-12-06): a book whose chapters sit under one title
 * bookmark split by bookmarks into ONE file. The "Bookmark level" choice
 * appears when the outline is nested, and level 2 previews one file per
 * chapter, named after it.
 */
describe("Split PDF · By bookmarks at a chosen level", () => {
  async function book(): Promise<Uint8Array> {
    const { PDFName, PDFString } = await import("pdf-lib");
    const doc = await PDFDocument.create();
    for (let i = 0; i < 6; i++) doc.addPage([300, 400]);
    const ctx = doc.context;
    const outlines = ctx.nextRef();
    const title = ctx.nextRef();
    const starts = [0, 2, 4];
    const kids = starts.map(() => ctx.nextRef());
    starts.forEach((start, i) => {
      ctx.assign(
        kids[i]!,
        ctx.obj({
          Title: PDFString.of(`Chapter ${i + 1}`),
          Parent: title,
          Dest: ctx.obj([doc.getPage(start).ref, PDFName.of("Fit")]),
          ...(i > 0 ? { Prev: kids[i - 1] } : {}),
          ...(i < starts.length - 1 ? { Next: kids[i + 1] } : {}),
        }),
      );
    });
    ctx.assign(
      title,
      ctx.obj({
        Title: PDFString.of("My Book"),
        Parent: outlines,
        Dest: ctx.obj([doc.getPage(0).ref, PDFName.of("Fit")]),
        First: kids[0],
        Last: kids[kids.length - 1],
        Count: kids.length,
      }),
    );
    ctx.assign(
      outlines,
      ctx.obj({ Type: "Outlines", First: title, Last: title, Count: 1 }),
    );
    doc.catalog.set(PDFName.of("Outlines"), outlines);
    return doc.save();
  }

  it("level 1 is one file; level 2 previews one file per chapter", async () => {
    render(
      <SplitEditor
        pdf={loaded(await book(), "book.pdf", 6)}
        onReset={() => {}}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: SPLIT_MODE_LABEL.bookmarks }),
    );
    const levels = await screen.findByRole(
      "group",
      { name: "Bookmark level" },
      { timeout: 5_000 },
    );
    // Level 1 by default: the one title bookmark, so one file.
    expect(screen.getByText("book-1-My Book.pdf")).toBeInTheDocument();
    expect(screen.queryByText("book-1-Chapter 1.pdf")).toBeNull();
    fireEvent.click(within(levels).getByRole("button", { name: "2" }));
    for (const name of [
      "book-1-Chapter 1.pdf",
      "book-2-Chapter 2.pdf",
      "book-3-Chapter 3.pdf",
    ]) {
      expect(screen.getByText(name)).toBeInTheDocument();
    }
    expect(screen.queryByText("book-1-My Book.pdf")).toBeNull();
  }, 20_000);

  /** An outline from a tree: `page` absent is a bookmark that opens nothing. */
  type Mark = { title: string; page?: number; kids?: Mark[] };
  async function outlined(pages: number, tree: Mark[]): Promise<Uint8Array> {
    const { PDFName, PDFString } = await import("pdf-lib");
    const doc = await PDFDocument.create();
    for (let i = 0; i < pages; i++) doc.addPage([300, 400]);
    const ctx = doc.context;
    const write = (marks: Mark[], parent: ReturnType<typeof ctx.nextRef>) => {
      const refs = marks.map(() => ctx.nextRef());
      marks.forEach((m, i) => {
        const kids = m.kids ? write(m.kids, refs[i]!) : [];
        ctx.assign(
          refs[i]!,
          ctx.obj({
            Title: PDFString.of(m.title),
            Parent: parent,
            ...(m.page === undefined
              ? {}
              : {
                  Dest: ctx.obj([doc.getPage(m.page).ref, PDFName.of("Fit")]),
                }),
            ...(i > 0 ? { Prev: refs[i - 1] } : {}),
            ...(i < marks.length - 1 ? { Next: refs[i + 1] } : {}),
            ...(kids.length > 0
              ? { First: kids[0], Last: kids.at(-1), Count: kids.length }
              : {}),
          }),
        );
      });
      return refs;
    };
    const outlines = ctx.nextRef();
    const top = write(tree, outlines);
    ctx.assign(
      outlines,
      ctx.obj({
        Type: "Outlines",
        First: top[0],
        Last: top.at(-1),
        Count: top.length,
      }),
    );
    doc.catalog.set(PDFName.of("Outlines"), outlines);
    return doc.save();
  }

  /**
   * Review findings 3 and 5 (2026-12-06): a title bookmark that opens no
   * page — a common container — left only level-2 marks, and By bookmarks
   * was greyed out as having "no top-level bookmarks", the very book shape
   * audit split-pdf#7 named. The mode is offered when any level has marks,
   * and starts on the shallowest one.
   */
  it("chapters under a title bookmark that opens no page: offered, one file per chapter", async () => {
    const bytes = await outlined(6, [
      {
        title: "My Novel",
        kids: [
          { title: "Chapter 1", page: 0 },
          { title: "Chapter 2", page: 2 },
          { title: "Chapter 3", page: 4 },
        ],
      },
    ]);
    render(
      <SplitEditor pdf={loaded(bytes, "novel.pdf", 6)} onReset={() => {}} />,
    );
    const button = screen.getByRole("button", {
      name: SPLIT_MODE_LABEL.bookmarks,
    });
    fireEvent.click(button);
    expect(
      await screen.findByText("novel-1-Chapter 1.pdf", undefined, {
        timeout: 5_000,
      }),
    ).toBeInTheDocument();
    expect(button).not.toHaveAttribute("aria-disabled");
    expect(screen.getByText("novel-2-Chapter 2.pdf")).toBeInTheDocument();
    expect(screen.getByText("novel-3-Chapter 3.pdf")).toBeInTheDocument();
    expect(screen.queryByText(/By bookmarks is unavailable/)).toBeNull();
  }, 20_000);

  /**
   * Review finding 7: level 2 cut ONLY at level-2 bookmarks, so a childless
   * top-level bookmark (an Appendix) was folded into the file before it,
   * named after the last chapter. A level now cuts at every bookmark down
   * to it; two on one page start one file, named after the deeper one.
   */
  it("level 2 cuts at every bookmark down to level 2, childless top-level ones included", async () => {
    const bytes = await outlined(7, [
      { title: "Preface", page: 0 },
      {
        title: "Part I",
        page: 1,
        kids: [
          { title: "Chapter 1", page: 2 },
          { title: "Chapter 2", page: 4 },
        ],
      },
      { title: "Appendix", page: 6 },
    ]);
    render(
      <SplitEditor pdf={loaded(bytes, "book.pdf", 7)} onReset={() => {}} />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: SPLIT_MODE_LABEL.bookmarks }),
    );
    const levels = await screen.findByRole(
      "group",
      { name: "Bookmark level" },
      { timeout: 5_000 },
    );
    fireEvent.click(within(levels).getByRole("button", { name: "2" }));
    for (const name of [
      "book-1-Preface.pdf",
      "book-2-Part I.pdf",
      "book-3-Chapter 1.pdf",
      "book-4-Chapter 2.pdf",
      "book-5-Appendix.pdf",
    ]) {
      expect(screen.getByText(name)).toBeInTheDocument();
    }
  }, 20_000);

  it("no bookmark opening a page: greyed out, and the reason names the depth that is read", async () => {
    const { MAX_BOOKMARK_LEVEL } = await import("@/lib/pdf/split-modes");
    const content = (await import("@/lib/tools/content/split-pdf")).default;
    // A bookmark that opens nothing is not one to cut at.
    const bytes = await outlined(3, [{ title: "Cover" }]);
    render(
      <SplitEditor pdf={loaded(bytes, "none.pdf", 3)} onReset={() => {}} />,
    );
    const note = await screen.findByText(
      /By bookmarks is unavailable/,
      undefined,
      { timeout: 5_000 },
    );
    const depth = `down to level ${MAX_BOOKMARK_LEVEL}`;
    expect(note.textContent).toContain(depth);
    expect(
      screen.getByRole("button", { name: SPLIT_MODE_LABEL.bookmarks }),
    ).toHaveAttribute("aria-disabled", "true");
    // The page's own words say the same depth, in the intro and the FAQ.
    const served = JSON.stringify(content);
    expect(served.split(depth).length - 1).toBe(2);
  }, 20_000);

  it("a flat outline offers no level choice", async () => {
    const { PDFName, PDFString } = await import("pdf-lib");
    const doc = await PDFDocument.create();
    for (let i = 0; i < 3; i++) doc.addPage([300, 400]);
    const ctx = doc.context;
    const outlines = ctx.nextRef();
    const item = ctx.nextRef();
    ctx.assign(
      item,
      ctx.obj({
        Title: PDFString.of("Only"),
        Parent: outlines,
        Dest: ctx.obj([doc.getPage(1).ref, PDFName.of("Fit")]),
      }),
    );
    ctx.assign(
      outlines,
      ctx.obj({ Type: "Outlines", First: item, Last: item, Count: 1 }),
    );
    doc.catalog.set(PDFName.of("Outlines"), outlines);
    render(
      <SplitEditor
        pdf={loaded(await doc.save(), "flat.pdf", 3)}
        onReset={() => {}}
      />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: SPLIT_MODE_LABEL.bookmarks }),
    );
    // Health: the outline was read.
    expect(
      await screen.findByText("flat-2-Only.pdf", undefined, { timeout: 5_000 }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Bookmark level" })).toBeNull();
  }, 20_000);
});

/**
 * The Compress size guide quotes this field by `SPLIT_SIZE_LABEL` (audit #2,
 * 2026-11-17): the field must be drawn from the same constants, with the
 * same label, minimum and step.
 */
describe("Split PDF: By file size field, as the size guide quotes it", () => {
  it("is labelled, bounded and stepped by the shared constants", async () => {
    const source = await pdfWithPages(3);
    render(
      <SplitEditor pdf={loaded(source, "deck.pdf", 3)} onReset={() => {}} />,
    );
    fireEvent.click(
      screen.getByRole("button", { name: SPLIT_MODE_LABEL.size }),
    );
    const input = screen.getByRole("spinbutton", {
      // The label wraps the field and its note, so the name starts with it.
      name: (name) => name.startsWith(SPLIT_SIZE_LABEL),
    });
    expect(input).toHaveAttribute("min", String(SPLIT_SIZE_MIN_MB));
    expect(input).toHaveAttribute("step", String(SPLIT_SIZE_STEP_MB));
    expect(SPLIT_SIZE_LABEL).toBe("Maximum size per file (MB)");
  });
});
