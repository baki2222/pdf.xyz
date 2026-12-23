// @vitest-environment jsdom
// @native-canvas
/**
 * One page-number sequence across several files (audit page-numbers#4), as a
 * person runs it: the numbers each row shows before the run, the order they
 * follow, and the DOWNLOADED files, whose text pdf.js reads page by page.
 *
 *   - every page of every file carries the next number, with no repeat;
 *   - the rows show each file's first and last number before the run, and
 *     the same ones after it;
 *   - moving a row by keyboard or by drag moves the numbers with it;
 *   - a locked file takes no numbers and the page says so before Run;
 *   - a file that fails during the run keeps its numbers: no other file's
 *     move, the page names the missing ones, and a retry fills them;
 *   - the next set starts where this one ended, in the batch or the editor;
 *   - ordinary numbering still restarts in each file until it is told not to.
 *
 * No module is mocked (`src/tests/mock-isolation.test.ts`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { resetAnnouncer } from "@/components/a11y/live-region";
import { keepCarry } from "@/lib/pdf/page-numbers-carry";
import { PDFJS_DOCUMENT_DEFAULTS } from "@/lib/pdf/wasm-assets";
import { ownerOnlyEncryptedPdf } from "@/tests/encrypted-pdf-fixture";
import { PageNumbersEditor } from "../page-numbers-runner";
import {
  PAGE_NUMBER_BATCH_CHANGED,
  PageNumbersBatch,
} from "./page-numbers-batch";

/** How long a count, a run or a ZIP may take here, in ms. */
const WAIT_MS = 30_000;
const TEST_MS = 90_000;

const router = {
  back: () => {},
  forward: () => {},
  refresh: () => {},
  push: () => {},
  replace: () => {},
  prefetch: () => {},
  hmrRefresh: () => {},
};

let downloads: Blob[] = [];
let pending: Blob | null = null;
const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;
beforeEach(() => {
  downloads = [];
  keepCarry(null);
  URL.createObjectURL = (obj: Blob | MediaSource) => {
    if (obj instanceof Blob) pending = obj;
    return "blob:page-numbers-sequence";
  };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {
    if (pending) downloads.push(pending);
    pending = null;
  });
});
afterEach(() => {
  cleanup();
  resetAnnouncer();
  keepCarry(null);
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
  vi.restoreAllMocks();
});

async function pdf(name: string, pages: number): Promise<File> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) doc.addPage([300, 400]);
  return new File([(await doc.save()).slice()], name, {
    type: "application/pdf",
  });
}

const locked = () =>
  new File([ownerOnlyEncryptedPdf().slice()], "locked.pdf", {
    type: "application/pdf",
  });

/** The file cannot be read on its `nth` read (its drive went away). */
function failsOnRead(file: File, nth: number): File {
  let reads = 0;
  const read = file.arrayBuffer.bind(file);
  Object.defineProperty(file, "arrayBuffer", {
    value: async () => {
      reads += 1;
      if (reads === nth) throw new Error("The file could not be read.");
      return read();
    },
  });
  return file;
}

/** Every page's text in a saved file, read by pdf.js. */
async function pageTexts(bytes: Uint8Array): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: bytes, ...PDFJS_DOCUMENT_DEFAULTS });
  const doc = await task.promise;
  try {
    const out: string[] = [];
    for (let n = 1; n <= doc.numPages; n += 1) {
      const content = await (await doc.getPage(n)).getTextContent();
      out.push(content.items.map((i) => ("str" in i ? i.str : "")).join(""));
    }
    return out;
  } finally {
    await task.destroy();
  }
}

/** "Download all", as [entry name, page texts], in the archive's order. */
async function archive(count: number): Promise<[string, string[]][]> {
  downloads = [];
  fireEvent.click(
    screen.getByRole("button", { name: `Download all (${count})` }),
  );
  await waitFor(() => expect(downloads).toHaveLength(1), { timeout: WAIT_MS });
  const zip = await JSZip.loadAsync(await downloads[0]!.arrayBuffer());
  const out: [string, string[]][] = [];
  for (const name of Object.keys(zip.files))
    out.push([
      name,
      await pageTexts(await zip.file(name)!.async("uint8array")),
    ]);
  return out;
}

function open(
  files: File[],
  props: Partial<{ onReset: () => void; onSingle: (f: File) => void }> = {},
) {
  return render(
    <AppRouterContext.Provider value={router as never}>
      <PageNumbersBatch
        files={files}
        onReset={props.onReset ?? (() => {})}
        onSingle={props.onSingle ?? (() => {})}
        arrival={null}
      />
    </AppRouterContext.Provider>,
  );
}

/** The single-file editor, opened on one file as the tool opens it. */
async function openEditor(file: File, pageCount: number) {
  return render(
    <AppRouterContext.Provider value={router as never}>
      <PageNumbersEditor
        pdf={{
          file,
          bytes: new Uint8Array(await file.arrayBuffer()),
          pageCount,
          rotations: Array.from({ length: pageCount }, () => 0 as const),
          digitalSignatures: 0,
        }}
        onReset={() => {}}
      />
    </AppRouterContext.Provider>,
  );
}

const tick = (name: RegExp) =>
  fireEvent.click(screen.getByRole("checkbox", { name }));

const rows = () =>
  within(screen.getByRole("list", { name: "Files in this batch" }))
    .getAllByRole("listitem")
    .map((li) => li.textContent ?? "");

function bates(prefix = "ACME-") {
  fireEvent.click(screen.getByRole("radio", { name: "Bates number" }));
  fireEvent.change(screen.getByLabelText("Prefix"), {
    target: { value: prefix },
  });
}

const settled = (name: string) =>
  screen.findByRole("heading", { name }, { timeout: WAIT_MS });

const A = (n: number) => `ACME-${String(n).padStart(6, "0")}`;
const range = (from: number, to: number) => `${A(from)} to ${A(to)}`;

describe("a Bates sequence across files", () => {
  it(
    "shows each file's numbers before the run, stamps exactly those, and shows them after",
    { timeout: TEST_MS },
    async () => {
      open([
        await pdf("a.pdf", 3),
        await pdf("b.pdf", 2),
        await pdf("c.pdf", 1),
      ]);
      bates();
      await waitFor(() => expect(rows()[2]).toContain(A(6)), {
        timeout: WAIT_MS,
      });
      expect(rows()[0]).toContain(range(1, 3));
      expect(rows()[1]).toContain(range(4, 5));
      // No file is passed over, so nothing is said about a gap.
      expect(document.querySelector("[data-sequence-notice]")).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Number 3 PDFs" }));
      await settled("Batch complete. 3 done, 0 failed.");
      expect(rows()[0]).toContain(range(1, 3));
      expect(rows()[1]).toContain(range(4, 5));
      expect(rows()[2]).toContain(A(6));
      expect(await archive(3)).toEqual([
        ["a-numbered.pdf", [A(1), A(2), A(3)]],
        ["b-numbered.pdf", [A(4), A(5)]],
        ["c-numbered.pdf", [A(6)]],
      ]);
    },
  );

  it(
    "follows the order set by the Move buttons, keeps their focus, and keeps the order on Run again",
    { timeout: TEST_MS },
    async () => {
      open([await pdf("a.pdf", 3), await pdf("b.pdf", 2)]);
      bates();
      await waitFor(() => expect(rows()[1]).toContain(range(4, 5)), {
        timeout: WAIT_MS,
      });
      const down = screen.getByRole("button", { name: "Move a.pdf down" });
      // Not focused first: jsdom keeps focus on a row it moves and a browser
      // does not, so only the list's own focus call can pass this here.
      fireEvent.click(down);
      expect(rows()[0]).toContain("b.pdf");
      expect(rows()[0]).toContain(range(1, 2));
      expect(rows()[1]).toContain(range(3, 5));
      expect(
        screen.getByRole("button", { name: "Move a.pdf down" }),
      ).toHaveFocus();
      expect(
        screen.getByText("Moved a.pdf to position 2 of 2."),
      ).toBeInTheDocument();
      // At the end already: the same press moves nothing.
      fireEvent.click(down);
      expect(rows()[1]).toContain("a.pdf");

      fireEvent.click(screen.getByRole("button", { name: "Number 2 PDFs" }));
      await settled("Batch complete. 2 done, 0 failed.");
      expect(await archive(2)).toEqual([
        ["b-numbered.pdf", [A(1), A(2)]],
        ["a-numbered.pdf", [A(3), A(4), A(5)]],
      ]);
      fireEvent.click(screen.getByRole("button", { name: "Run again" }));
      expect(rows()[0]).toContain("b.pdf");
      expect(rows()[1]).toContain(range(3, 5));
    },
  );

  it("follows the order set by a drag", { timeout: TEST_MS }, async () => {
    open([await pdf("a.pdf", 3), await pdf("b.pdf", 2)]);
    bates();
    await waitFor(() => expect(rows()[1]).toContain(range(4, 5)), {
      timeout: WAIT_MS,
    });
    const [a, b] = within(
      screen.getByRole("list", { name: "Files in this batch" }),
    ).getAllByRole("listitem") as [HTMLElement, HTMLElement];
    fireEvent.dragStart(b);
    fireEvent.dragOver(a);
    fireEvent.drop(a);
    fireEvent.dragEnd(b);
    expect(rows()[0]).toContain("b.pdf");
    expect(rows()[0]).toContain(range(1, 2));
    expect(rows()[1]).toContain(range(3, 5));
  });

  it(
    "a locked file takes no numbers, is named before Run, and leaves no gap",
    { timeout: TEST_MS },
    async () => {
      open([await pdf("a.pdf", 2), locked(), await pdf("c.pdf", 2)]);
      bates();
      await waitFor(
        () =>
          expect(
            document.querySelector("[data-sequence-notice]")?.textContent,
          ).toMatch(/^locked\.pdf can’t be numbered/),
        { timeout: WAIT_MS },
      );
      expect(rows()[1]).toContain("It takes no numbers.");
      expect(rows()[2]).toContain(range(3, 4));
      fireEvent.click(screen.getByRole("button", { name: "Number 3 PDFs" }));
      await settled("Batch complete. 2 done, 1 failed.");
      // Still said beside the result.
      expect(
        document.querySelector("[data-sequence-notice]")?.textContent,
      ).toMatch(/^locked\.pdf can’t be numbered/);
      expect(await archive(2)).toEqual([
        ["a-numbered.pdf", [A(1), A(2)]],
        ["c-numbered.pdf", [A(3), A(4)]],
      ]);
    },
  );

  it(
    "a file that fails in the run keeps its numbers, says which are missing, and a retry fills them",
    { timeout: TEST_MS },
    async () => {
      open([
        await pdf("a.pdf", 2),
        // Read once to count its pages; the run's own read fails.
        failsOnRead(await pdf("b.pdf", 3), 2),
        await pdf("c.pdf", 1),
      ]);
      bates();
      await waitFor(() => expect(rows()[2]).toContain(A(6)), {
        timeout: WAIT_MS,
      });
      fireEvent.click(screen.getByRole("button", { name: "Number 3 PDFs" }));
      await settled("Batch complete. 2 done, 1 failed.");
      expect(
        document.querySelector("[data-sequence-notice]")?.textContent,
      ).toContain(`b.pdf failed: ${range(3, 5)} are in no file.`);
      expect(rows()[1]).toContain(`${range(3, 5)} in no file`);
      // c.pdf was not moved up into the gap.
      expect(await archive(2)).toEqual([
        ["a-numbered.pdf", [A(1), A(2)]],
        ["c-numbered.pdf", [A(6)]],
      ]);
      fireEvent.click(screen.getByRole("button", { name: "Retry failed (1)" }));
      await settled("Batch complete. 3 done, 0 failed.");
      expect(document.querySelector("[data-sequence-notice]")).toBeNull();
      expect((await archive(3))[1]).toEqual([
        "b-numbered.pdf",
        [A(3), A(4), A(5)],
      ]);
    },
  );

  it(
    "a file whose page count changed after it was counted is refused, not numbered into the next file's range",
    { timeout: TEST_MS },
    async () => {
      const longer = await pdf("b.pdf", 4);
      const b = await pdf("b.pdf", 2);
      const first = b.arrayBuffer.bind(b);
      let reads = 0;
      Object.defineProperty(b, "arrayBuffer", {
        value: () => ((reads += 1) === 1 ? first() : longer.arrayBuffer()),
      });
      open([await pdf("a.pdf", 1), b, await pdf("c.pdf", 1)]);
      bates();
      await waitFor(() => expect(rows()[2]).toContain(A(4)), {
        timeout: WAIT_MS,
      });
      fireEvent.click(screen.getByRole("button", { name: "Number 3 PDFs" }));
      await settled("Batch complete. 2 done, 1 failed.");
      expect(rows()[1]).toContain(PAGE_NUMBER_BATCH_CHANGED);
      expect((await archive(2)).map(([, texts]) => texts)).toEqual([
        [A(1)],
        [A(4)],
      ]);
    },
  );

  it(
    "offers the next number, and the next set or single file starts there, once",
    { timeout: TEST_MS },
    async () => {
      const onReset = vi.fn();
      open([await pdf("a.pdf", 2), await pdf("b.pdf", 2)], { onReset });
      bates();
      await waitFor(() => expect(rows()[1]).toContain(range(3, 4)), {
        timeout: WAIT_MS,
      });
      fireEvent.click(screen.getByRole("button", { name: "Number 2 PDFs" }));
      await settled("Batch complete. 2 done, 0 failed.");
      expect(
        screen.getByText(/^The next number in this sequence is/),
      ).toHaveTextContent(A(5));
      fireEvent.click(
        screen.getByRole("button", { name: "Number more files" }),
      );
      expect(onReset).toHaveBeenCalledTimes(1);
      cleanup();
      open([await pdf("c.pdf", 1), await pdf("d.pdf", 1)]);
      expect(screen.getByLabelText("First number")).toHaveValue(5);
      expect(
        screen.getByText(/Carrying on from your last run: First number is 5\./),
      ).toBeInTheDocument();
      await waitFor(() => expect(rows()[1]).toContain(A(6)), {
        timeout: WAIT_MS,
      });
      // Taken once: files opened after it start at 1, not at 5 again.
      cleanup();
      open([await pdf("e.pdf", 1), await pdf("f.pdf", 1)]);
      expect(screen.getByLabelText("First number")).toHaveValue(1);

      cleanup();
      keepCarry({
        style: "bates",
        prefix: "ACME-",
        digits: 6,
        format: "{n}",
        numeral: "arabic",
        facing: false,
        skipCover: false,
        boxed: false,
        position: "bottom-center",
        startAt: 5,
      });
      await openEditor(await pdf("g.pdf", 2), 2);
      expect(screen.getByLabelText("First number")).toHaveValue(5);
      fireEvent.click(screen.getByRole("button", { name: /Add page numbers/ }));
      expect(
        await screen.findByText(
          new RegExp(`${range(5, 6)}, next ${A(7)}`),
          {},
          { timeout: WAIT_MS },
        ),
      ).toBeInTheDocument();
    },
  );

  it(
    "holds Run for a prefix no number can be written in, and says why",
    { timeout: TEST_MS },
    async () => {
      open([await pdf("a.pdf", 1), await pdf("b.pdf", 1)]);
      bates("X{date}");
      await screen.findByText(
        /Page numbers cannot fill "\{date\}"/,
        {},
        { timeout: WAIT_MS },
      );
      expect(
        screen.getByRole("button", { name: "Number 2 PDFs" }),
      ).toHaveAttribute("aria-disabled", "true");
    },
  );
});

describe("the settings go on with the sequence", () => {
  const checked = (name: RegExp) =>
    (screen.getByRole("checkbox", { name }) as HTMLInputElement).checked;

  it(
    "Number more files keeps the box and the blank cover, in the next set and in the editor",
    { timeout: TEST_MS },
    async () => {
      const finish = async () => {
        open([await pdf("a.pdf", 2), await pdf("b.pdf", 2)]);
        tick(/Continue from file to file/);
        tick(/Leave the cover unnumbered/);
        tick(/Box behind the number/);
        await waitFor(() => expect(rows()[1]).toContain("4 · 2 pages"), {
          timeout: WAIT_MS,
        });
        fireEvent.click(screen.getByRole("button", { name: "Number 2 PDFs" }));
        await settled("Batch complete. 2 done, 0 failed.");
        fireEvent.click(
          screen.getByRole("button", { name: "Number more files" }),
        );
        cleanup();
      };
      await finish();
      open([await pdf("c.pdf", 3), await pdf("d.pdf", 3)]);
      expect(checked(/Box behind the number/)).toBe(true);
      expect(checked(/Leave the cover unnumbered/)).toBe(true);
      await waitFor(() => expect(rows()[1]).toContain("9 to 10"), {
        timeout: WAIT_MS,
      });
      expect(rows()[0]).toContain("6 to 7");
      cleanup();

      await finish();
      await openEditor(await pdf("e.pdf", 3), 3);
      expect(checked(/Box behind the number/)).toBe(true);
      expect(checked(/Leave the cover unnumbered/)).toBe(true);
      // The cover box is under a closed panel by default: carried on, it shows.
      expect(
        screen.getByRole("button", { name: /Pages, font and color/ }),
      ).toHaveAttribute("aria-expanded", "true");
      // And the way back puts every carried setting back.
      fireEvent.click(screen.getByRole("button", { name: "Use defaults" }));
      expect(checked(/Box behind the number/)).toBe(false);
      expect(checked(/Leave the cover unnumbered/)).toBe(false);
      expect(screen.getByLabelText("First number")).toHaveValue(1);
    },
  );

  it(
    "removing files down to one keeps a continued run's First number",
    { timeout: TEST_MS },
    async () => {
      const onSingle = vi.fn();
      open([await pdf("a.pdf", 2), await pdf("b.pdf", 2)], { onSingle });
      tick(/Continue from file to file/);
      fireEvent.change(screen.getByLabelText("First number"), {
        target: { value: "50" },
      });
      await waitFor(() => expect(rows()[1]).toContain("52 to 53"), {
        timeout: WAIT_MS,
      });
      fireEvent.click(screen.getByRole("button", { name: /Remove b\.pdf/ }));
      expect(onSingle).toHaveBeenCalledTimes(1);
      cleanup();
      await openEditor(onSingle.mock.calls[0]![0] as File, 2);
      expect(screen.getByLabelText("First number")).toHaveValue(50);
    },
  );

  it(
    "a Bates prefix whose value would change between files is refused before Run",
    { timeout: TEST_MS },
    async () => {
      open([await pdf("a.pdf", 2), await pdf("b.pdf", 1)]);
      const run = () => screen.getByRole("button", { name: "Number 2 PDFs" });
      for (const token of ["{pagecount}", "{Total:3}", "{pages}"]) {
        bates(`${token}-`);
        await screen.findByText(
          (text) => text.startsWith(`Take ${token} out of the prefix.`),
          {},
          { timeout: WAIT_MS },
        );
        expect(run()).toHaveAttribute("aria-disabled", "true");
      }
      // Control: the same press runs with a plain prefix.
      bates("P-");
      await waitFor(
        () => expect(run()).not.toHaveAttribute("aria-disabled", "true"),
        { timeout: WAIT_MS },
      );
    },
  );
});

describe("one file's Bates result", () => {
  const result = async (list: string) => {
    keepCarry({
      style: "bates",
      prefix: "S-",
      digits: 6,
      format: "{n}",
      numeral: "arabic",
      facing: false,
      skipCover: false,
      boxed: false,
      position: "bottom-center",
      startAt: 1,
    });
    await openEditor(await pdf("one.pdf", 6), 6);
    fireEvent.click(
      screen.getByRole("button", { name: /Pages, font and color/ }),
    );
    if (list) {
      fireEvent.click(screen.getByRole("radio", { name: "Selected pages" }));
      fireEvent.change(screen.getByLabelText(/^Pages to number \(/), {
        target: { value: list },
      });
    }
    fireEvent.click(screen.getByRole("button", { name: /Add page numbers/ }));
    const text = (
      await screen.findByText(/numbered · S-/, {}, { timeout: WAIT_MS })
    ).textContent;
    cleanup();
    return text;
  };

  it(
    "says which numbers inside its range are on no page",
    { timeout: TEST_MS },
    async () => {
      expect(await result("2-3, 5")).toContain(
        "S-000002 to S-000005 (S-000004 is on no page), next S-000006",
      );
      expect(await result("1, 4-5")).toContain(
        "S-000001 to S-000005 (S-000002 to S-000003 are on no page), next",
      );
      expect(await result("1, 3, 6")).toContain(
        "S-000001 to S-000006 (3 numbers between them are on no page), next",
      );
      // Controls: no gap, nothing said.
      expect(await result("2-4")).toContain("S-000002 to S-000004, next");
      expect(await result("")).toContain("S-000001 to S-000006, next");
      expect(await result("4")).toContain("· S-000004, next S-000005");
    },
  );
});

describe("ordinary page numbers across files", () => {
  it(
    "restart in each file until Continue from file to file is ticked, then {total} is the set's",
    { timeout: TEST_MS },
    async () => {
      open([await pdf("a.pdf", 2), await pdf("b.pdf", 3)]);
      // Off: today's list, with no order to change and no number shown.
      expect(rows()[1]).toBe("b.pdfQueued");
      expect(screen.queryByRole("button", { name: /^Move / })).toBeNull();
      expect(
        screen.getByText(/Numbering restarts in each file, at First number\./),
      ).toBeInTheDocument();
      fireEvent.click(
        screen.getByRole("checkbox", { name: /Continue from file to file/ }),
      );
      await waitFor(() => expect(rows()[1]).toContain("3 to 5"), {
        timeout: WAIT_MS,
      });
      fireEvent.click(screen.getByRole("button", { name: "Number 2 PDFs" }));
      await settled("Batch complete. 2 done, 0 failed.");
      expect(await archive(2)).toEqual([
        ["a-numbered.pdf", ["Page 1 of 5", "Page 2 of 5"]],
        ["b-numbered.pdf", ["Page 3 of 5", "Page 4 of 5", "Page 5 of 5"]],
      ]);
    },
  );
});
