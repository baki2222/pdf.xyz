// @vitest-environment jsdom
// @native-canvas
/**
 * Webpage to PDF's list of addresses (audit webpage-to-pdf#6), driven through
 * the tool's own panel with the worker at the wire: what each request
 * carried, how many there were, and what the page says about each address.
 * `e2e/webpage-list.spec.ts` reads the files a person downloads.
 */
import { PDFDict, PDFDocument, PDFHexString, PDFName } from "pdf-lib";
import { InToolPage } from "@/tests/in-tool-page";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import {
  ADDRESS_LIST_CLOSE,
  ADDRESS_LIST_LABEL,
  ADDRESS_LIST_OPEN,
  ADDRESS_OUTPUTS,
} from "@/lib/batch/webpage-copy";
import { WEBPAGE_CAPTURE_LABELS } from "@/lib/jobs/webpage-capture-options";
import { LEFT_OUT_TITLE } from "@/lib/pdf/left-out-page";
import { getToolBySlug } from "@/lib/tools";
import { READY_WORKER_STATUS } from "@/tests/ready-worker-status";
import { LOST_CONNECTION } from "../../worker-job";
import { HtmlRenderWorkerPanel } from "../../html-render-worker-panel";
import { untaggedSentence } from "../../untagged-note";

/** What the browser was given to save. No module is mocked
 * (`src/tests/mock-isolation.test.ts`): the join is the real one. */
let saved: { name: string; blob: Blob }[] = [];
let pending: Blob | null = null;
/** Serve results no PDF engine can open. */
let broken = false;
const { createObjectURL, revokeObjectURL } = URL;
/** Each job's PDF, titled by its address. */
const pdfOf = async (title: string) => {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  doc.addPage();
  return doc.save();
};
/** The saved PDF's bookmarks, in order. */
async function bookmarks(blob: Blob): Promise<string[]> {
  const doc = await PDFDocument.load(new Uint8Array(await blob.arrayBuffer()));
  const out: string[] = [];
  let at = doc.catalog
    .lookup(PDFName.of("Outlines"), PDFDict)
    .lookupMaybe(PDFName.of("First"), PDFDict);
  while (at) {
    out.push(at.lookup(PDFName.of("Title"), PDFHexString).decodeText());
    at = at.lookupMaybe(PDFName.of("Next"), PDFDict);
  }
  return out;
}

/** The words of the saved PDF's last page, read by pdf.js. */
async function lastPage(blob: Blob): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(await blob.arrayBuffer()),
  });
  const doc = await task.promise;
  const { items } = await (await doc.getPage(doc.numPages)).getTextContent();
  await task.destroy();
  return items.map((item) => ("str" in item ? item.str : "")).join(" ");
}

const tool = getToolBySlug("webpage-to-pdf")!;

/** Job bodies sent, in order. */
let sent: Record<string, unknown>[] = [];
let deleted: string[] = [];
/** Addresses whose job fails, until the test clears them. */
let failing = new Set<string>();
/** Addresses whose page was too long to print with tags. */
let untagged = new Set<string>();
/** Keep every job running. */
let hang = false;
/** Refuse this create (1-based) with the hourly limit. */
let limited = 0;
/** From this create on (1-based), the connection is gone; 0 is never. */
let offlineFrom = 0;
/** Hold only creates from this one on (1-based). */
let heldFrom = 1;
/** Hold each create's answer until this settles. */
let held: Promise<void> | null = null;

const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

beforeEach(() => {
  sent = [];
  deleted = [];
  failing = new Set();
  untagged = new Set();
  hang = false;
  limited = 0;
  held = null;
  heldFrom = 1;
  offlineFrom = 0;
  let creates = 0;
  broken = false;
  saved = [];
  URL.createObjectURL = (made: Blob | MediaSource) => {
    if (made instanceof Blob) pending = made;
    return "blob:webpage-batch";
  };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    if (pending) saved.push({ name: this.download, blob: pending });
    pending = null;
  });
  const urls: string[] = [];
  const job = (id: number) => {
    const url = urls[id]!;
    const now = "2026-12-23T00:00:00.000Z";
    const status = hang
      ? "processing"
      : failing.has(url)
        ? "failed"
        : "completed";
    return {
      jobId: `job_${id}`,
      tool: "webpage-to-pdf",
      capability: "secure-worker",
      status,
      progress: 0,
      createdAt: now,
      updatedAt: now,
      expiresAt: now,
      retention: { inputTtlMinutes: 0, outputTtlMinutes: 60 },
      ...(status === "failed"
        ? { error: { code: "processing_failed", message: `No ${url}` } }
        : {}),
      ...(status === "completed"
        ? {
            ...(untagged.has(url)
              ? { results: { print: { untagged: true } } }
              : {}),
            artifacts: [
              {
                artifactId: `a${id}`,
                filename: `page-${id}.pdf`,
                contentType: "application/pdf",
                bytes: 8,
                url: `/art/${id}`,
                expiresAt: now,
              },
            ],
          }
        : {}),
    };
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = String(input);
      if (path.endsWith("/api/worker/status"))
        return reply(READY_WORKER_STATUS);
      if (path.endsWith("/api/jobs")) {
        creates += 1;
        if (creates === limited)
          return new Response(
            JSON.stringify({
              error: { code: "rate_limited", message: "Too many." },
            }),
            {
              status: 429,
              headers: {
                "content-type": "application/json",
                "Retry-After": "1800",
              },
            },
          );
        if (offlineFrom > 0 && creates >= offlineFrom)
          throw new TypeError("Failed to fetch");
        if (held && creates >= heldFrom) await held;
        const body = JSON.parse(
          new TextDecoder().decode(new Uint8Array(init!.body as ArrayBuffer)),
        ) as {
          options: { url: string };
        };
        sent.push(body);
        urls.push(body.options.url);
        return reply(job(urls.length - 1));
      }
      const at = /\/api\/jobs\/job_(\d+)/.exec(path);
      if (at) {
        if (init?.method === "DELETE") {
          deleted.push(at[1]!);
          return reply({ ...job(Number(at[1])), status: "canceled" });
        }
        return reply(job(Number(at[1])));
      }
      if (path.startsWith("/art/"))
        return new Response(
          (broken
            ? new TextEncoder().encode("%PDF-1.7\n%%EOF\n")
            : await pdfOf(urls[Number(path.split("/").pop())]!)) as BodyInit,
          {
            headers: { "content-type": "application/pdf" },
          },
        );
      return reply({});
    }),
  );
});
afterEach(() => {
  cleanup();
  URL.createObjectURL = createObjectURL;
  URL.revokeObjectURL = revokeObjectURL;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const sentUrls = () =>
  sent.map((b) => (b.options as Record<string, unknown>).url);
const button = (name: string | RegExp) => screen.findByRole("button", { name });

async function open() {
  render(
    <InToolPage tool={tool}>
      <HtmlRenderWorkerPanel tool={tool} />
    </InToolPage>,
  );
  await screen.findByText("Secure server");
}
async function openList(text: string) {
  await open();
  fireEvent.click(await button(ADDRESS_LIST_OPEN));
  const box =
    await screen.findByLabelText<HTMLTextAreaElement>(ADDRESS_LIST_LABEL);
  fireEvent.change(box, { target: { value: text } });
  return box;
}

const THREE = "https://a.example/1\nb.example\nhttps://c.example/3";
const THREE_URLS = [
  "https://a.example/1",
  "https://b.example",
  "https://c.example/3",
];

describe("Webpage to PDF, a list of addresses", () => {
  it("one job per address in the order given, each with every choice", async () => {
    await open();
    fireEvent.click(
      screen.getByRole("checkbox", { name: WEBPAGE_CAPTURE_LABELS.stamp }),
    );
    fireEvent.click(await button(ADDRESS_LIST_OPEN));
    const box = await screen.findByLabelText(ADDRESS_LIST_LABEL);
    await waitFor(() => expect(box).toHaveFocus());
    fireEvent.change(box, { target: { value: THREE } });
    expect(screen.getByText("Applied to all 3 addresses")).toBeInTheDocument();
    // A choice made before the list opened, and one made in it.
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: WEBPAGE_CAPTURE_LABELS.hideOverlays,
      }),
    );
    expect(
      screen.getByText(/up to 3 of the 60 server jobs an hour/),
    ).toBeInTheDocument();
    expect(sent).toEqual([]);
    fireEvent.click(await button("Render 3 pages"));
    await screen.findByRole("heading", {
      name: "List complete. 3 done, 0 failed.",
    });
    expect(sentUrls()).toEqual(THREE_URLS);
    for (const { options } of sent)
      expect(options).toMatchObject({ stamp: true, hideOverlays: true });
    // The same choices for each: only the address differs.
    const rest = sent.map((b) => ({ ...(b.options as object), url: "" }));
    expect(new Set(rest.map((o) => JSON.stringify(o))).size).toBe(1);
    fireEvent.click(await button("Download one PDF (3 pages)"));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]!.name).toBe("pdfxyz-webpages.pdf");
    expect(await bookmarks(saved[0]!.blob)).toEqual(THREE_URLS);
  });

  it("a page printed without tags says so: on its own card, and in its row", async () => {
    const said = () =>
      screen.queryAllByText(/without the tags a screen reader/);
    untagged.add("https://a.example/1");
    await open();
    const field = screen.getByRole("textbox", { name: /address/i });
    fireEvent.change(field, { target: { value: "https://a.example/1" } });
    fireEvent.click(await button("Render PDF"));
    await screen.findByText("Your PDF is ready.", { selector: "p" });
    expect(said().map((p) => p.textContent)).toEqual([
      "This page is very long, so its PDF was made without the tags a screen reader uses to find headings and tables, and without bookmarks.",
    ]);
    cleanup();

    await openList(THREE);
    fireEvent.click(await button("Render 3 pages"));
    await screen.findByRole("heading", { name: /List complete/ });
    expect(said()).toHaveLength(1);
    expect(said()[0]!.closest("li")).toHaveTextContent("https://a.example/1");
    // An uploaded page's PDF never had bookmarks to lose.
    const job = { results: { print: { untagged: true } } } as never;
    expect(untaggedSentence(job, false)).toMatch(/headings and tables\.$/);
  });

  it("a refused address is named before Run, never sent, and named again after", async () => {
    await openList(`${THREE}\nhttp://localhost:3000/\nhttps://a.example/1`);
    const box = () =>
      screen.getByText("Left out, and never sent").parentElement!;
    const rows = within(box()).getAllByRole("listitem");
    // The repeated one is captured once: named here, and not as missing.
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^Line 4: http:\/\/localhost:3000\/\. .{20,}/),
      expect.stringMatching(/^Line 5: https:\/\/a\.example\/1\. .*line 1/),
    ]);
    fireEvent.click(await button("Render 3 pages"));
    await screen.findByRole("heading", { name: /List complete/ });
    expect(sentUrls()).toEqual(THREE_URLS);
    expect(within(box()).getAllByRole("listitem")).toHaveLength(2);
    // Four pages were asked for: a repeated line is not a missing page.
    fireEvent.click(await button("Download one PDF (3 of 4 pages)"));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(await bookmarks(saved[0]!.blob)).toEqual([
      ...THREE_URLS,
      LEFT_OUT_TITLE,
    ]);
  });

  it("a page that fails costs only itself: it is named, left out of the PDF, and tried again alone", async () => {
    failing.add("https://b.example");
    await openList(THREE);
    fireEvent.click(await button("Render 3 pages"));
    await screen.findByRole("heading", {
      name: "List complete. 2 done, 1 failed.",
    });
    expect(
      screen.getByText(/The one PDF holds 2 of 3 pages/),
    ).toBeInTheDocument();
    fireEvent.click(await button("Download one PDF (2 of 3 pages)"));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(await bookmarks(saved[0]!.blob)).toEqual([
      THREE_URLS[0],
      THREE_URLS[2],
      LEFT_OUT_TITLE,
    ]);
    failing.clear();
    fireEvent.click(await button("Retry failed (1)"));
    await screen.findByRole("heading", {
      name: "List complete. 3 done, 0 failed.",
    });
    expect(sentUrls()).toEqual([...THREE_URLS, "https://b.example"]);
    fireEvent.click(await button("Download one PDF (3 pages)"));
    await waitFor(() => expect(saved).toHaveLength(2));
    // In the list's order, not the order they came back in.
    expect(await bookmarks(saved[1]!.blob)).toEqual(THREE_URLS);
  });

  it("Cancel stops the running job once, sends no other, and keeps the list for the rest", async () => {
    hang = true;
    await openList(THREE);
    fireEvent.click(await button("Render 3 pages"));
    await waitFor(() => expect(sent).toHaveLength(1));
    fireEvent.click(await button("Cancel"));
    await waitFor(() => expect(deleted).toEqual(["0"]));
    expect(sentUrls()).toEqual(["https://a.example/1"]);
    fireEvent.click(await button("List the 3 not captured"));
    const box =
      await screen.findByLabelText<HTMLTextAreaElement>(ADDRESS_LIST_LABEL);
    expect(box.value.split("\n")).toEqual(THREE_URLS);
    expect(await button("Render 3 pages")).toBeInTheDocument();
  });

  it("Cancel before the job has an id still stops that job, once", async () => {
    let release!: () => void;
    held = new Promise((r) => (release = r));
    hang = true;
    await openList(THREE);
    fireEvent.click(await button("Render 3 pages"));
    // The request is out, and its answer is not back.
    await waitFor(() =>
      expect(vi.mocked(fetch).mock.calls.some(([u]) => u === "/api/jobs")).toBe(
        true,
      ),
    );
    fireEvent.click(await button("Cancel"));
    expect(deleted).toEqual([]);
    release();
    await waitFor(() => expect(deleted).toEqual(["0"]));
    expect(sent).toHaveLength(1);
  });

  it("the one PDF saved right after Cancel names the page that was running", async () => {
    let release!: () => void;
    held = new Promise((r) => (release = r));
    heldFrom = 2;
    await openList(THREE);
    fireEvent.click(await button("Render 3 pages"));
    await screen.findByText(/page-0\.pdf/);
    fireEvent.click(await button("Cancel"));
    // The second job's request is still out.
    fireEvent.click(await button("Download one PDF (1 of 3 pages)"));
    await waitFor(() => expect(saved).toHaveLength(1));
    const last = await lastPage(saved[0]!.blob);
    expect(last).toContain("holds 1 of the 3 web addresses");
    expect(last).toContain("https://b.example");
    expect(last).toContain("https://c.example/3");
    release();
    await waitFor(() => expect(deleted).toEqual(["1"]));
  });

  it("addresses past ten come back in the box, after a full run and after a stop", async () => {
    const all = Array.from({ length: 12 }, (_, i) => `https://a.example/${i}`);
    await openList(all.join("\n"));
    fireEvent.click(await button("Render 10 pages"));
    await screen.findByRole("heading", {
      name: "List complete. 10 done, 0 failed.",
    });
    expect(
      await button("Download one PDF (10 of 12 pages)"),
    ).toBeInTheDocument();
    fireEvent.click(await button("List the 2 not captured"));
    let box =
      await screen.findByLabelText<HTMLTextAreaElement>(ADDRESS_LIST_LABEL);
    expect(box.value.split("\n")).toEqual(all.slice(10));

    fireEvent.change(box, { target: { value: all.join("\n") } });
    limited = 11 + 2;
    fireEvent.click(await button("Render 10 pages"));
    await screen.findByText(/The finished pages can be downloaded/);
    fireEvent.click(
      (await screen.findAllByRole("button", { name: /Cancel/ }))[0]!,
    );
    fireEvent.click(await button("List the 10 not captured"));
    box = await screen.findByLabelText<HTMLTextAreaElement>(ADDRESS_LIST_LABEL);
    expect(box.value.split("\n")).toEqual(all.slice(2));
  });

  it("a very long list: what was never read is counted on the page and in the PDF", async () => {
    await openList(
      Array.from({ length: 250 }, (_, i) => `https://a.example/${i}`).join(
        "\n",
      ),
    );
    fireEvent.click(await button("Render 10 pages"));
    fireEvent.click(await button("Download one PDF (10 of 250 pages)"));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(
      screen.getByText(
        /holds 10 of 250 pages. Its last page names 190 of the 240/,
      ),
    ).toBeInTheDocument();
    expect(await lastPage(saved[0]!.blob)).toContain("And 50 more");
    expect(await button("List the 240 not captured")).toBeInTheDocument();
  });

  it("a lost connection says so in the single address's words, on the row and in the PDF", async () => {
    offlineFrom = 2;
    await openList(THREE);
    fireEvent.click(await button("Render 3 pages"));
    fireEvent.click(await button("Download one PDF (1 of 3 pages)"));
    expect(screen.getAllByText(LOST_CONNECTION.message)).toHaveLength(2);
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
    await waitFor(() => expect(saved).toHaveLength(1));
    const last = await lastPage(saved[0]!.blob);
    expect(last).toContain("Lost the connection");
    expect(last).not.toContain("Failed to fetch");
  });

  it("the hourly limit pauses the list instead of failing the rest", async () => {
    limited = 2;
    await openList(THREE);
    fireEvent.click(await button("Render 3 pages"));
    expect(
      await screen.findByText(/The finished pages can be downloaded/),
    ).toBeInTheDocument();
    expect(sentUrls()).toEqual(["https://a.example/1"]);
    fireEvent.click(
      (await screen.findAllByRole("button", { name: /Cancel/ }))[0]!,
    );
    expect(await button("List the 2 not captured")).toBeInTheDocument();
    expect(await button("Download one PDF (1 of 3 pages)")).toBeInTheDocument();
  });

  it("a pasted list opens the box with it; one pasted link stays in the field", async () => {
    await open();
    const field = screen.getByLabelText("Web address");
    const paste = (text: string) =>
      fireEvent.paste(field, { clipboardData: { getData: () => text } });
    // `false` is a paste the page took over.
    for (const one of [
      "https://a.example/1",
      "https://a.example/a-long-\nlink-over-two-lines",
      "https://a.example/?u=https://b.example",
      "  a.example \n",
    ])
      expect(paste(one), one).toBe(true);
    expect(paste("https://a.example/1\nhttps://b.example")).toBe(false);
    const box =
      await screen.findByLabelText<HTMLTextAreaElement>(ADDRESS_LIST_LABEL);
    expect(box.value).toBe("https://a.example/1\nhttps://b.example");
    // Back: the field has the list's first address, and the focus.
    fireEvent.click(await button(ADDRESS_LIST_CLOSE));
    const back = screen.getByLabelText<HTMLInputElement>("Web address");
    expect(back.value).toBe("https://a.example/1");
    expect(back).toHaveFocus();
    // And the list is still there.
    fireEvent.click(await button(ADDRESS_LIST_OPEN));
    expect(
      (await screen.findByLabelText<HTMLTextAreaElement>(ADDRESS_LIST_LABEL))
        .value,
    ).toBe("https://a.example/1\nhttps://b.example");
  });

  it("an address typed in the field since joins the list as it opens again", async () => {
    await openList("https://a.example/1\nhttps://b.example");
    fireEvent.click(await button(ADDRESS_LIST_CLOSE));
    fireEvent.change(screen.getByLabelText("Web address"), {
      target: { value: "https://new.example/one" },
    });
    fireEvent.click(await button(ADDRESS_LIST_OPEN));
    const box = () =>
      screen.findByLabelText<HTMLTextAreaElement>(ADDRESS_LIST_LABEL);
    const all =
      "https://a.example/1\nhttps://b.example\nhttps://new.example/one";
    expect((await box()).value).toBe(all);
    // Nothing typed since: nothing is added.
    fireEvent.click(await button(ADDRESS_LIST_CLOSE));
    fireEvent.click(await button(ADDRESS_LIST_OPEN));
    expect((await box()).value).toBe(all);
  });

  it("a full address with bare ones under it is a list, a link broken in two is not", async () => {
    await open();
    const field = screen.getByLabelText("Web address");
    const paste = (text: string) =>
      fireEvent.paste(field, { clipboardData: { getData: () => text } });
    for (const one of [
      "https://a.example/a-long-\nlink-over-two-lines",
      "https://a.example/a-long-\nannual-report.pdf",
      "https://a.example/v1.2/\n2.0/notes",
    ])
      expect(paste(one), one).toBe(true);
    expect(
      paste("https://site.example/terms\r\nsite.example/privacy\r\nb.example"),
    ).toBe(false);
    fireEvent.click(await button("Render 3 pages"));
    await screen.findByRole("heading", { name: /List complete/ });
    expect(sentUrls()).toEqual([
      "https://site.example/terms",
      "https://site.example/privacy",
      "https://b.example",
    ]);
  });

  it("hosts pasted with no scheme, one per line, are a list too", async () => {
    await open();
    expect(
      fireEvent.paste(screen.getByLabelText("Web address"), {
        clipboardData: { getData: () => "a.example\nb.example/2" },
      }),
    ).toBe(false);
    expect(await button("Render 2 pages")).toBeInTheDocument();
  });

  it("the choice of a ZIP makes it the main download, with no job", async () => {
    await openList(THREE);
    fireEvent.click(await button("Render 3 pages"));
    await screen.findByRole("heading", { name: /List complete/ });
    fireEvent.click(
      screen.getByRole("radio", { name: ADDRESS_OUTPUTS[1].label }),
    );
    expect(
      screen.queryByRole("button", { name: /Download one PDF/ }),
    ).toBeNull();
    expect(await button("Download all (3)")).toBeInTheDocument();
    expect(sent).toHaveLength(3);
  });

  it("a join that fails says so and leaves every page's own download", async () => {
    broken = true;
    await openList(THREE);
    fireEvent.click(await button("Render 3 pages"));
    fireEvent.click(await button("Download one PDF (3 pages)"));
    expect((await screen.findByRole("alert")).textContent).toContain(
      "could not be joined",
    );
    expect(saved).toEqual([]);
    expect(await button("Download page-1.pdf")).toBeInTheDocument();
  });
});
