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

function open(files: File[], props: Partial<{ onReset: () => void }> = {}) {
  return render(
    <AppRouterContext.Provider value={router as never}>
      <PageNumbersBatch
        files={files}
        onReset={props.onReset ?? (() => {})}
        onSingle={() => {}}
        arrival={null}
      />
    </AppRouterContext.Provider>,
  );
}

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
      const more = () =>
        fireEvent.click(
          screen.getByRole("button", {
            name: `Number more files from ${A(5)}`,
          }),
        );
      more();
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
        position: "bottom-center",
        startAt: 5,
      });
      const one = await pdf("g.pdf", 2);
      render(
        <AppRouterContext.Provider value={router as never}>
          <PageNumbersEditor
            pdf={{
              file: one,
              bytes: new Uint8Array(await one.arrayBuffer()),
              pageCount: 2,
              rotations: [0, 0],
              digitalSignatures: 0,
            }}
            onReset={() => {}}
          />
        </AppRouterContext.Provider>,
      );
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
