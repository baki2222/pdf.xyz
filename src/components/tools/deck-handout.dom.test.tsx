// @vitest-environment jsdom
/**
 * PowerPoint to PDF's handout, through the page's own panel with the worker
 * at the wire (audit powerpoint-to-pdf#3, 2026-12-27).
 *
 * What is read is the FILE the Download button hands the browser: how many
 * sheets it has and what paper they are. The job request is read too, since a
 * handout is the browser's work and must not reach the worker.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { PDFDocument } from "pdf-lib";
import { InToolPage } from "@/tests/in-tool-page";
import { stubJobNetwork } from "@/tests/stub-job-network";
import { READY_WORKER_STATUS } from "@/tests/ready-worker-status";
import { resetTelemetry } from "@/lib/telemetry/track";
import { resetAnnouncer } from "@/components/a11y/live-region";
import { resetUnsavedForTests } from "@/lib/intent/unsaved";
import { getToolBySlug } from "@/lib/tools";
import { OFFICE_CONVERSION_RUN_LABEL } from "@/lib/tools/office-run-label";
import { COMBINE_PDFS_LABEL } from "@/lib/batch/worker-copy";
import {
  HANDOUT_COUNTS,
  HANDOUT_LABEL,
  HANDOUT_PAPER_LABEL,
  HANDOUT_RTL_LABEL,
  handoutCountLabel,
} from "@/lib/pdf/deck-handout-options";
import {
  HANDOUT_AGAIN,
  HANDOUT_FAILED,
  INCLUDE_HIDDEN_SLIDES_LABEL,
  INCLUDE_NOTES_LABEL,
  NOTES_OR_HANDOUT,
} from "@/lib/workers/office-conversion/slide-export";
import { resetWorkerStatusForTests } from "./use-worker-status";
import { OfficeConversionWorkerPanel } from "./office-conversion-worker-panel";

const TOOL = getToolBySlug("powerpoint-to-pdf")!;
const STATUS = { ...READY_WORKER_STATUS, pptExportOptions: true };
const WAIT = { timeout: 8000 };
const A4 = [595, 842];
const LETTER = [612, 792];

/** `slides` pages 960 x 540, as LibreOffice writes a widescreen deck. */
async function deckPdf(slides: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < slides; i += 1) doc.addPage([960, 540]);
  return new Uint8Array(await doc.save());
}

/** What each Download handed the browser, in order. */
function catchDownloads() {
  const files: { name: string; blob: Blob }[] = [];
  let last: Blob;
  vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
    last = blob as Blob;
    return "blob:x";
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    if (this.download) files.push({ name: this.download, blob: last });
  });
  return files;
}

const bytesOf = (blob: Blob) =>
  new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });

const paperOf = async (blob: Blob) =>
  (await PDFDocument.load(await bytesOf(blob)))
    .getPages()
    .map((p) => [Math.round(p.getWidth()), Math.round(p.getHeight())]);

/** The page with these decks dropped; job n answers with `pdfs[n]`. */
async function open(pdfs: Uint8Array[], status = STATUS) {
  resetWorkerStatusForTests({ sleep: () => Promise.resolve() });
  let n = 0;
  const net = stubJobNetwork(status, () => {
    const i = n++;
    return {
      status: "completed",
      artifact: {
        artifact: {
          artifactId: `a${i}`,
          filename: `Deck ${i + 1}.pdf`,
          contentType: "application/pdf",
          bytes: pdfs[i]!.length,
          url: `/__art/${i}`,
          expiresAt: new Date(0).toISOString(),
        },
        bytes: pdfs[i]!,
      },
    };
  });
  const view = render(
    <InToolPage tool={TOOL}>
      <OfficeConversionWorkerPanel tool={TOOL} />
    </InToolPage>,
  );
  const input =
    view.container.querySelector<HTMLInputElement>('input[type="file"]')!;
  fireEvent.change(input, {
    target: {
      files: pdfs.map((_, i) => new File(["PK"], `Deck ${i + 1}.pptx`)),
    },
  });
  await screen.findByText("Deck 1.pptx", undefined, WAIT);
  return { net, files: catchDownloads() };
}

const handout = () =>
  screen.findByRole("combobox", { name: HANDOUT_LABEL }, WAIT);
const choose = async (count: string) =>
  fireEvent.change(await handout(), { target: { value: count } });

async function convert() {
  const run = await screen.findByRole(
    "button",
    { name: OFFICE_CONVERSION_RUN_LABEL },
    WAIT,
  );
  await waitFor(() => expect(run).not.toBeDisabled(), WAIT);
  fireEvent.click(run);
}

const press = async (name: string | RegExp) =>
  fireEvent.click(await screen.findByRole("button", { name }, WAIT));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetTelemetry();
  resetAnnouncer();
  resetUnsavedForTests();
  resetWorkerStatusForTests();
  sessionStorage.clear();
});

describe("PowerPoint to PDF's handout", () => {
  it("off by default: the PDF is the server's own, byte for byte, and the request the one it always was", async () => {
    const pdf = await deckPdf(7);
    const { net, files } = await open([pdf]);
    expect(await handout()).toHaveValue("");
    expect(
      screen.queryByRole("combobox", { name: HANDOUT_PAPER_LABEL }),
    ).toBeNull();
    await convert();
    await press("Download Deck 1.pdf");
    expect(net.jobBodies[0]!.options).toEqual({});
    expect(files.map((f) => f.name)).toEqual(["Deck 1.pdf"]);
    expect(await bytesOf(files[0]!.blob)).toEqual(pdf);
  });

  it("offers every count, the 3 with lines", async () => {
    await open([await deckPdf(1)]);
    const list = (await handout()) as HTMLSelectElement;
    expect([...list.options].slice(1).map((o) => o.text)).toEqual(
      HANDOUT_COUNTS.map(handoutCountLabel),
    );
    expect(list.options[3]!.text).toMatch(/^3 .*lines/);
  });

  it("3 to a sheet: the download is a handout, the plain PDF one press away, and the worker is told nothing", async () => {
    const pdf = await deckPdf(7);
    const { net, files } = await open([pdf]);
    await choose("3");
    await convert();
    await press("Download Deck 1-handout.pdf");
    expect(screen.getByText(/7 slides on 3 sheets/)).toBeVisible();
    await press("Download one slide per page instead");
    expect(files.map((f) => f.name)).toEqual([
      "Deck 1-handout.pdf",
      "Deck 1.pdf",
    ]);
    expect(await paperOf(files[0]!.blob)).toEqual([LETTER, LETTER, LETTER]);
    expect(await bytesOf(files[1]!.blob)).toEqual(pdf);
    expect(net.jobBodies[0]!.options).toEqual({});
  });

  it("another choice after the job lays the same PDF out again, with no second job", async () => {
    const { net, files } = await open([await deckPdf(7)]);
    await convert();
    await screen.findByRole("button", { name: "Download Deck 1.pdf" }, WAIT);
    await choose("6");
    fireEvent.change(
      screen.getByRole("combobox", { name: HANDOUT_PAPER_LABEL }),
      { target: { value: "a4" } },
    );
    await screen.findByText(/7 slides on 2 sheets/, undefined, WAIT);
    await press("Download Deck 1-handout.pdf");
    expect(await paperOf(files[0]!.blob)).toEqual([A4, A4]);
    // From the moment of another choice the old layout cannot be saved.
    await choose("2");
    expect(
      screen.queryByRole("button", { name: "Download Deck 1-handout.pdf" }),
    ).toBeNull();
    await screen.findByText(/7 slides on 4 sheets/, undefined, WAIT);
    await choose("");
    await screen.findByRole("button", { name: "Download Deck 1.pdf" }, WAIT);
    expect(net.jobBodies).toHaveLength(1);
  });

  it("right to left is offered once there is an order to turn", async () => {
    await open([await deckPdf(1)]);
    const box = () =>
      screen.queryByRole("checkbox", { name: HANDOUT_RTL_LABEL });
    await handout();
    expect(box()).toBeNull();
    await choose("1");
    expect(box()).toBeNull();
    await choose("4");
    expect(box()).not.toBeNull();
  });

  it("notes pages and a handout turn each other off, and say why; hidden slides stay", async () => {
    const { net } = await open([await deckPdf(2)]);
    const notes = await screen.findByRole(
      "checkbox",
      { name: INCLUDE_NOTES_LABEL },
      WAIT,
    );
    const hidden = screen.getByRole("checkbox", {
      name: INCLUDE_HIDDEN_SLIDES_LABEL,
    });
    expect(screen.queryByText(NOTES_OR_HANDOUT)).toBeNull();
    fireEvent.click(notes);
    expect(await handout()).toHaveAttribute("aria-disabled", "true");
    // Off, it keeps its place in the tab order and takes no choice.
    expect(await handout()).toBeEnabled();
    await choose("2");
    expect(await handout()).toHaveValue("");
    expect(screen.getByText(NOTES_OR_HANDOUT)).toBeVisible();
    fireEvent.click(notes);
    expect(await handout()).toHaveAttribute("aria-disabled", "false");
    expect(await handout()).toHaveValue("");
    await choose("2");
    expect(notes).toHaveAttribute("aria-disabled", "true");
    expect(notes).toBeEnabled();
    fireEvent.click(notes);
    expect(notes).not.toBeChecked();
    expect(hidden).toHaveAttribute("aria-disabled", "false");
    // Off, it is drawn like its neighbour, only fainter.
    expect([...notes.closest("label")!.classList]).toEqual([
      ...hidden.closest("label")!.classList,
      "opacity-60",
    ]);
    expect(screen.getByText(NOTES_OR_HANDOUT)).toBeVisible();
    fireEvent.click(hidden);
    await convert();
    await screen.findByText(/2 slides on 1 sheet\./, undefined, WAIT);
    expect(net.jobBodies[0]!.options).toEqual({ includeHiddenSlides: true });
  });

  it("a layout that fails leaves the converted PDF, and says so", async () => {
    const broken = new TextEncoder().encode("%PDF-1.7\nnot laid out\n%%EOF\n");
    const { files } = await open([broken]);
    await choose("6");
    await convert();
    await press("Download Deck 1.pdf");
    expect(screen.getByText(HANDOUT_FAILED)).toBeVisible();
    expect(await bytesOf(files[0]!.blob)).toEqual(new Uint8Array(broken));
  });

  it("is on no other Office page", async () => {
    resetWorkerStatusForTests({ sleep: () => Promise.resolve() });
    stubJobNetwork(STATUS);
    const word = getToolBySlug("word-to-pdf")!;
    render(
      <InToolPage tool={word}>
        <OfficeConversionWorkerPanel tool={word} />
      </InToolPage>,
    );
    await screen.findByRole(
      "button",
      { name: OFFICE_CONVERSION_RUN_LABEL },
      WAIT,
    );
    expect(screen.queryByRole("combobox", { name: HANDOUT_LABEL })).toBeNull();
  });
});

describe("a batch of decks", () => {
  it("each deck gets its handout, the joined PDF starts each on a new sheet, and one that fails is kept as it was", async () => {
    // 5 slides on 3 sheets, 1 on 1: joined without a new sheet, 3 sheets.
    const { net, files } = await open([await deckPdf(5), await deckPdf(1)]);
    await choose("2");
    fireEvent.click(screen.getByRole("checkbox", { name: COMBINE_PDFS_LABEL }));
    await press(/^Convert 2 /);
    await press("Download one PDF (2 files)");
    await waitFor(() => expect(files).toHaveLength(1), WAIT);
    expect(await paperOf(files[0]!.blob)).toEqual([
      LETTER,
      LETTER,
      LETTER,
      LETTER,
    ]);
    await press("Download Deck 2-handout.pdf");
    expect(files[1]!.name).toBe("Deck 2-handout.pdf");
    expect(net.jobBodies.map((b) => b.options)).toEqual([{}, {}]);
  });

  it("a deck that cannot be laid out keeps its PDF, with the sentence on its row", async () => {
    const broken = new TextEncoder().encode("%PDF-1.7\nnot laid out\n%%EOF\n");
    const { files } = await open([await deckPdf(5), broken]);
    await choose("6");
    await press(/^Convert 2 /);
    await press("Download Deck 2.pdf");
    expect(await bytesOf(files[0]!.blob)).toEqual(new Uint8Array(broken));
    expect(screen.getByText(HANDOUT_FAILED)).toBeInTheDocument();
    await screen.findByRole(
      "button",
      { name: "Download Deck 1-handout.pdf" },
      WAIT,
    );
  });

  it("Run again with another layout uses the PDFs already here; another job option sends the decks again", async () => {
    const decks = [await deckPdf(5), await deckPdf(1)];
    const { net, files } = await open([...decks, ...decks]);
    // `open` answers job n with pdfs[n]; four files, one job each.
    await choose("2");
    await press(/^Convert 4 /);
    await screen.findByRole(
      "button",
      { name: "Download Deck 4-handout.pdf" },
      WAIT,
    );
    expect(screen.getByText(HANDOUT_AGAIN)).toBeVisible();
    expect(net.jobBodies).toHaveLength(4);
    await press("Run again");
    expect(screen.queryByText(HANDOUT_AGAIN)).toBeNull();
    await choose("6");
    await press(/^Convert 4 /);
    await press("Download Deck 1-handout.pdf");
    expect(await paperOf(files[0]!.blob)).toEqual([LETTER]);
    // And back to one slide per page: the server's own file, unchanged.
    await press("Run again");
    expect(screen.getByText(/this run uploads nothing/)).toBeVisible();
    await choose("");
    await press(/^Convert 4 /);
    await press("Download Deck 1.pdf");
    expect(await bytesOf(files[1]!.blob)).toEqual(decks[0]);
    expect(net.jobBodies, "no second job for a layout").toHaveLength(4);
    // Hidden slides are the job's work: that does need the server.
    await press("Run again");
    fireEvent.click(
      screen.getByRole("checkbox", { name: INCLUDE_HIDDEN_SLIDES_LABEL }),
    );
    expect(screen.queryByText(/this run uploads nothing/)).toBeNull();
    await press(/^Convert 4 /);
    await waitFor(() => expect(net.jobBodies.length).toBeGreaterThan(4), WAIT);
    expect(net.jobBodies[4]!.options).toEqual({ includeHiddenSlides: true });
  });

  it("the same while the worker does not offer notes and hidden slides", async () => {
    // Its options are then absent altogether: the key must still be one.
    const { net } = await open(
      [await deckPdf(5), await deckPdf(1)],
      READY_WORKER_STATUS as typeof STATUS,
    );
    await choose("2");
    await press(/^Convert 2 /);
    await press("Run again");
    expect(
      screen.queryByRole("checkbox", { name: INCLUDE_NOTES_LABEL }),
      "control: not offered",
    ).toBeNull();
    await choose("6");
    await press(/^Convert 2 /);
    await screen.findByRole(
      "button",
      { name: "Download Deck 2-handout.pdf" },
      WAIT,
    );
    expect(net.jobBodies).toHaveLength(2);
  });
});
