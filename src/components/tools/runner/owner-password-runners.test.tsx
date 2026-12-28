// @vitest-environment jsdom
// @native-canvas
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PDFDocument } from "pdf-lib";
import { getRunnerKind } from "@/lib/pdf/registry";
import { PDF_NEEDS_PASSWORD_MESSAGE } from "@/lib/pdf/encryption";
import { whereFor } from "@/lib/pdf/remedies";
import {
  OWNER_PASSWORD_BUTTON,
  OWNER_PASSWORD_LABEL,
  PDF_PASSWORD_BUTTON,
  PDF_PASSWORD_LABEL,
  type OwnerPasswordTool,
} from "@/lib/pdf/owner-password-copy";
import {
  AES256_BOTH_PASSWORDS_FIXTURE,
  AES256_NO_GRANT_FIXTURE,
  FIXTURE_OPEN_PASSWORD,
  OPEN_PASSWORD_FIXTURE,
  NO_ASSEMBLE_COPY_FIXTURE,
  OPEN_PASSWORD_RESTRICTED_FIXTURE,
  RESTRICTED_FIXTURE_DIR,
  readRestrictedFixture,
  type GrantFixture,
} from "@/tests/restricted-pdf-fixtures";
import { readFileSync } from "node:fs";
import path from "node:path";
import { ToolRunner } from "./tool-runner";
import { runnerMounted } from "@/tests/runner-mounted";
import { getToolBySlug } from "@/lib/tools";
import { InToolPage } from "@/tests/in-tool-page";
import {
  OWNER_OPENED_NOTE,
  OWNER_PASSWORD_HINT,
  OWNER_WRONG_PASSWORD,
  PASSWORD_OPENED_NOTE,
  PDF_WRONG_PASSWORD,
  ownerRefusalMessage,
  ownerWithheldMessage,
} from "./owner-password";

/**
 * The owner-password field of Merge PDF, Extract Pages, Delete Pages,
 * Rotate PDF and Extract Images (competitor-audit backlog #11), and since
 * 2026-12-28 of Split PDF, Organize Pages, Multiple Pages per Sheet and PDF
 * Booklet Maker, through each page's own runner: a real File dropped, the refusal, the field, the
 * password typed, the tool's own buttons, and the Blob handed to the
 * browser, read back.
 *
 * THE RULE: only the owner password opens the file here. The open password
 * of a file whose author restricts it is refused with the reason; a wrong
 * one says it is not the owner password; with none, the refusal points at
 * the field. And the password goes nowhere: not into storage, not over
 * the network, not left in the field.
 */

const router = {
  back: () => {},
  forward: () => {},
  refresh: () => {},
  push: () => {},
  replace: () => {},
  prefetch: () => {},
  hmrRefresh: () => {},
};
function Router({ children }: { children: ReactNode }) {
  return (
    <AppRouterContext.Provider value={router as never}>
      {children}
    </AppRouterContext.Provider>
  );
}

let downloads: Blob[] = [];
let stored: string[] = [];
let fetched: string[] = [];
const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;
beforeEach(() => {
  downloads = [];
  stored = [];
  fetched = [];
  URL.createObjectURL = (obj: Blob | MediaSource) => {
    if (obj instanceof Blob) downloads.push(obj);
    return `blob:owner-password-test/${downloads.length}`;
  };
  URL.revokeObjectURL = () => {};
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    stored.push(`${key}=${value}`);
  });
  vi.stubGlobal("fetch", (input: unknown) => {
    fetched.push(String(input));
    return Promise.reject(new Error("no network in this test"));
  });
});
afterEach(() => {
  cleanup();
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function pdfFile(bytes: Uint8Array, name: string): File {
  return new File([bytes.slice()], name, { type: "application/pdf" });
}

/** An unencrypted two-page PDF: the grant fixtures' base. */
const PLAIN = new Uint8Array(
  readFileSync(path.join(RESTRICTED_FIXTURE_DIR, "grant-base.pdf")),
);

async function mount(slug: OwnerPasswordTool, files: File[]) {
  const kind = getRunnerKind(slug);
  expect(kind, slug).toBeTruthy();
  const { container } = render(
    <Router>
      {slug === "booklet-pdf" ? (
        // One runner kind with Multiple Pages per Sheet: the page picks.
        <InToolPage tool={getToolBySlug(slug)!}>
          <ToolRunner kind={kind!} slug={slug} />
        </InToolPage>
      ) : (
        <ToolRunner kind={kind!} slug={slug} />
      )}
    </Router>,
  );
  await runnerMounted(container);
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  expect(input, "the dropzone file input").not.toBeNull();
  fireEvent.change(input!, { target: { files } });
  return screen.findByLabelText(OWNER_PASSWORD_LABEL, undefined, {
    timeout: 15_000,
  });
}

async function submit(field: HTMLElement, password: string) {
  fireEvent.change(field, { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: OWNER_PASSWORD_BUTTON }));
  // Cleared before the check returns.
  expect((field as HTMLInputElement).value).toBe("");
}

async function download(name: RegExp): Promise<Uint8Array> {
  const button = await screen.findByRole(
    "button",
    { name },
    { timeout: 20_000 },
  );
  const before = downloads.length;
  fireEvent.click(button);
  expect(downloads).toHaveLength(before + 1);
  return new Uint8Array(await downloads.at(-1)!.arrayBuffer());
}

async function run(name: RegExp) {
  const button = await screen.findByRole(
    "button",
    { name },
    { timeout: 15_000 },
  );
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
}

async function viewer(bytes: Uint8Array, password = "") {
  const lib = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = lib.getDocument({ data: bytes.slice(), password, verbosity: 0 });
  const doc = await task.promise;
  try {
    const rotations: number[] = [];
    for (let i = 1; i <= doc.numPages; i += 1)
      rotations.push((await doc.getPage(i)).rotate);
    return { permissions: await doc.getPermissions(), rotations };
  } finally {
    await task.destroy();
  }
}

/** Open the tool on `fixture` and type its owner password: the tool's work. */
async function ownerOpens(slug: OwnerPasswordTool, fixture: GrantFixture) {
  const files =
    slug === "merge-pdf"
      ? [
          pdfFile(PLAIN, "first.pdf"),
          pdfFile(readRestrictedFixture(fixture.file), "locked.pdf"),
        ]
      : [pdfFile(readRestrictedFixture(fixture.file), "locked.pdf")];
  const field = await mount(slug, files);
  expect(screen.getByText(OWNER_PASSWORD_HINT[slug])).toBeTruthy();
  await submit(field, "not-the-owner-password");
  await screen.findByText(OWNER_WRONG_PASSWORD, undefined, { timeout: 15_000 });
  await submit(field, fixture.owner);
  const note = await screen.findByText(OWNER_OPENED_NOTE[slug], undefined, {
    timeout: 15_000,
  });
  // The form is gone; the focus is on what replaced it, not on <body>.
  await waitFor(() =>
    expect(document.activeElement).toBe(note.closest("[data-owner-opened]")),
  );
}

/**
 * Added 2026-12-28 (finding organize-4): these sent the same file to Unlock
 * PDF, an upload, while their sisters above opened it here.
 */
const MORE_NEW_FILE_TOOLS = [
  "split-pdf",
  "organize-pages",
  "n-up-pdf",
  "booklet-pdf",
  // Finding pictures-6, the same day.
  "split-pdf-pages-in-half",
] as const;

/** Each one's own work on the two-page file, and what it saves. */
const WORK: Record<
  (typeof MORE_NEW_FILE_TOOLS)[number],
  { work: () => Promise<void>; saves: RegExp; pages: number }
> = {
  "split-pdf": {
    work: async () => {
      fireEvent.change(await screen.findByDisplayValue("1-1, 2-2"), {
        target: { value: "2" },
      });
      await run(/^split into 1 file$/i);
    },
    saves: /^download pdf$/i,
    pages: 1,
  },
  "organize-pages": {
    work: async () => {
      fireEvent.click(
        (
          await screen.findAllByRole("button", { name: "Duplicate page 1" })
        )[0]!,
      );
      await run(/^apply & export$/i);
    },
    saves: /^download organized pdf$/i,
    pages: 3,
  },
  "n-up-pdf": {
    work: () => run(/^create sheets$/i),
    saves: /^download pdf$/i,
    pages: 1,
  },
  "booklet-pdf": {
    work: () => run(/^create booklet$/i),
    saves: /^download pdf$/i,
    pages: 2,
  },
  "split-pdf-pages-in-half": {
    work: () => run(/^split pages$/i),
    saves: /^download split pdf$/i,
    pages: 4,
  },
};

const FIXTURES = [AES256_NO_GRANT_FIXTURE, NO_ASSEMBLE_COPY_FIXTURE] as const;

describe("the owner password, typed under a restricted file's refusal", () => {
  for (const fixture of FIXTURES) {
    it(`merge-pdf - ${fixture.file}: the decrypted copy joins the merge; the merged PDF has no encryption`, async () => {
      await ownerOpens("merge-pdf", fixture);
      await run(/^merge/i);
      const out = await download(/download merged pdf/i);
      // pdf-lib refuses any /Encrypt: loading it proves there is none.
      expect((await PDFDocument.load(out)).getPageCount()).toBe(
        2 + fixture.pageCount,
      );
    }, 60_000);

    it(`extract-pages - ${fixture.file}: extracts into a new PDF with no encryption`, async () => {
      await ownerOpens("extract-pages", fixture);
      fireEvent.click(screen.getByRole("button", { name: "Select all" }));
      await run(/^extract 2 pages$/i);
      const out = await download(/^download pdf$/i);
      expect((await PDFDocument.load(out)).getPageCount()).toBe(2);
    }, 60_000);

    it(`remove-pages - ${fixture.file}: deletes a page into a new PDF with no encryption`, async () => {
      await ownerOpens("remove-pages", fixture);
      fireEvent.click(screen.getByRole("button", { name: "Odd pages" }));
      await run(/^delete 1 page$/i);
      const out = await download(/^download pdf$/i);
      expect((await PDFDocument.load(out)).getPageCount()).toBe(1);
    }, 60_000);

    for (const slug of MORE_NEW_FILE_TOOLS)
      it(`${slug} - ${fixture.file}: the work is done here, into a new PDF with no encryption, and the result says so`, async () => {
        await ownerOpens(slug, fixture);
        const { work, saves, pages } = WORK[slug];
        await work();
        const out = await download(saves);
        expect((await PDFDocument.load(out)).getPageCount()).toBe(pages);
        // Still there with the result: what it lost, in the sisters' words.
        expect(screen.getByText(OWNER_OPENED_NOTE[slug]).textContent).toMatch(
          /ha(?:s|ve) no password or restrictions\.$/,
        );
      }, 60_000);

    it(`rotate-pdf - ${fixture.file}: rotated under the author's own encryption, grant and owner password kept`, async () => {
      const original = readRestrictedFixture(fixture.file);
      await ownerOpens("rotate-pdf", fixture);
      fireEvent.click(screen.getByRole("button", { name: /^right$/i }));
      await run(/apply rotation/i);
      const out = await download(/download rotated pdf/i);
      // An incremental update onto the original: every byte of it kept.
      expect(out.subarray(0, original.length)).toEqual(original);
      await expect(PDFDocument.load(out)).rejects.toThrow();
      const read = await viewer(out);
      expect(read.permissions).toEqual(fixture.permissions);
      expect(read.rotations).toEqual([90, 90]);
    }, 60_000);

    it(`extract-images - ${fixture.file}: the picture comes out; the PDF is not changed`, async () => {
      await ownerOpens("extract-images", fixture);
      await run(/^extract images$/i);
      const out = await download(/^download image$/i);
      expect([...out.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    }, 60_000);
  }

  for (const slug of [
    "merge-pdf",
    "extract-pages",
    "remove-pages",
    "rotate-pdf",
    "extract-images",
    ...MORE_NEW_FILE_TOOLS,
  ] as const)
    it(`${slug}: a file with BOTH passwords: refused as today, the field under it; the open password is refused with the reason; the owner password opens it`, async () => {
      const fixture = AES256_BOTH_PASSWORDS_FIXTURE;
      const locked = pdfFile(readRestrictedFixture(fixture.file), "both.pdf");
      const field = await mount(
        slug,
        slug === "merge-pdf" ? [pdfFile(PLAIN, "first.pdf"), locked] : [locked],
      );
      // INVERTED 2026-11-17 (review): this pinned PDF_NEEDS_PASSWORD_MESSAGE
      // ("Remove the password with Unlock PDF first, then try again") over
      // a field that says to type the owner password here. The refusal now
      // points at the field; the tool-wide sentence is gone from the page.
      expect(
        screen.getAllByText(
          ownerRefusalMessage(
            slug,
            "needs-password",
            slug === "merge-pdf" ? "both.pdf" : undefined,
          ),
          { exact: false },
        ).length,
      ).toBeGreaterThan(0);
      expect(
        screen.queryAllByText(PDF_NEEDS_PASSWORD_MESSAGE, { exact: false }),
      ).toEqual([]);
      // The tool-wide refusal's REMEDY stays, in the single-file tools: one
      // Unlock PDF link, which password it wants, and where the file goes
      // (G.7 row 4 — CI's Playwright smoke caught the field's refusal
      // dropping it, 2026-11-17). Merge PDF's list never carried a file.
      const block = field.closest("[data-owner-refusal]")!;
      expect(block.getAttribute("data-owner-refusal")).toBe(slug);
      const refusal = block.querySelector("[role=alert]")!;
      const links = [...refusal.querySelectorAll("a")].map(
        (a) => a.textContent,
      );
      expect(links).toEqual(["Open Unlock PDF"]);
      if (slug === "merge-pdf") {
        expect(refusal.querySelector("[data-remedy]")).toBeNull();
      } else {
        expect(refusal.textContent).toContain(
          "Open Unlock PDF with the password that opens it.",
        );
        expect(refusal.textContent).toContain(
          whereFor("server", true) ?? "a sentence",
        );
      }
      // The field is not inside a live region: a wrong password announces
      // its own error, not the whole refusal again.
      expect(field.closest("[role=alert]")).toBeNull();
      await submit(field, FIXTURE_OPEN_PASSWORD);
      await screen.findByText(
        /That password opens this PDF, but it is not the owner password/,
        undefined,
        { timeout: 15_000 },
      );
      expect(screen.queryByText(OWNER_OPENED_NOTE[slug])).toBeNull();
      await submit(field, fixture.owner);
      await screen.findByText(OWNER_OPENED_NOTE[slug], undefined, {
        timeout: 15_000,
      });
    }, 60_000);

  for (const slug of ["rotate-pdf", "extract-images"] as const)
    it(`${slug}: the OPEN password serves when the author grants what the tool does; nothing is lifted`, async () => {
      const fixture = OPEN_PASSWORD_RESTRICTED_FIXTURE; // grants 1024 and 16
      const original = readRestrictedFixture(fixture.file);
      const field = await mount(slug, [pdfFile(original, "granted.pdf")]);
      await submit(field, FIXTURE_OPEN_PASSWORD);
      const note = await screen.findByText(
        PASSWORD_OPENED_NOTE[slug],
        undefined,
        { timeout: 15_000 },
      );
      await waitFor(() =>
        expect(document.activeElement).toBe(
          note.closest("[data-owner-opened]"),
        ),
      );
      if (slug === "rotate-pdf") {
        fireEvent.click(screen.getByRole("button", { name: /^right$/i }));
        await run(/apply rotation/i);
        const out = await download(/download rotated pdf/i);
        expect(out.subarray(0, original.length)).toEqual(original);
        await expect(PDFDocument.load(out)).rejects.toThrow();
        const read = await viewer(out, FIXTURE_OPEN_PASSWORD);
        expect(read.permissions).toEqual(fixture.permissions);
        expect(read.rotations).toEqual([90, 90]);
      } else {
        await run(/^extract images$/i);
        const out = await download(/^download image$/i);
        expect([...out.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
      }
    }, 60_000);

  it("a new page order on such a file is asked about before it is left", async () => {
    await ownerOpens("organize-pages", AES256_NO_GRANT_FIXTURE);
    fireEvent.click(screen.getByRole("button", { name: "Duplicate page 1" }));
    const ask = vi.spyOn(window, "confirm").mockReturnValue(false);
    const another = screen.getByRole("button", { name: "Choose another PDF" });
    fireEvent.click(another);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(screen.getByText(OWNER_OPENED_NOTE["organize-pages"])).toBeTruthy();
    ask.mockReturnValue(true);
    fireEvent.click(another);
    await waitFor(() =>
      expect(
        screen.queryByText(OWNER_OPENED_NOTE["organize-pages"]),
      ).toBeNull(),
    );
  }, 60_000);

  for (const slug of ["split-pdf", "remove-pages"] as const)
    it(`${slug}: a file opened with its password can be changed for another`, async () => {
      // organize-6, 2026-12-28. The page has no replace target here, so the
      // way back is the tool's own drop box, and the header offers no other.
      await ownerOpens(slug, AES256_NO_GRANT_FIXTURE);
      expect(screen.queryByRole("button", { name: "Change file" })).toBeNull();
      fireEvent.click(
        screen.getByRole("button", { name: "Choose another PDF" }),
      );
      await waitFor(() =>
        expect(screen.queryByText(OWNER_OPENED_NOTE[slug])).toBeNull(),
      );
      expect(
        document.querySelector(
          '[data-single-pdf-runner="empty"] input[type="file"]',
        ),
      ).not.toBeNull();
    }, 60_000);

  /**
   * The picture tools (finding pictures-6, 2026-12-28). They draw a file that
   * only restricts printing or copying with no password at all, so the one
   * they stop is the one that needs a password to open. Its pictures are
   * drawn and read back in e2e/owner-password.spec.ts: jsdom has no canvas.
   */
  describe.each(["pdf-to-jpg", "pdf-to-png", "pdf-to-tiff"] as const)(
    "%s",
    (slug) => {
      const passwordField = async (file: string) => {
        const { container } = render(
          <Router>
            <ToolRunner kind={getRunnerKind(slug)!} slug={slug} />
          </Router>,
        );
        await runnerMounted(container);
        fireEvent.change(container.querySelector('input[type="file"]')!, {
          target: { files: [pdfFile(readRestrictedFixture(file), "a.pdf")] },
        });
        return screen.findByLabelText(PDF_PASSWORD_LABEL, undefined, {
          timeout: 15_000,
        });
      };
      const type = async (field: HTMLElement, password: string) => {
        fireEvent.change(field, { target: { value: password } });
        fireEvent.click(
          screen.getByRole("button", { name: PDF_PASSWORD_BUTTON }),
        );
        expect((field as HTMLInputElement).value).toBe("");
      };
      const pageReady = () =>
        screen.findByRole(
          "button",
          { name: /^(?:convert|render) 2 pages$/i },
          { timeout: 15_000 },
        );

      it("the password that opens the PDF opens it here", async () => {
        const field = await passwordField(OPEN_PASSWORD_FIXTURE.file);
        await type(field, "not-the-password");
        await screen.findByText(PDF_WRONG_PASSWORD, undefined, {
          timeout: 15_000,
        });
        expect(
          screen.queryByRole("button", {
            name: /^(?:convert|render) 2 pages$/i,
          }),
        ).toBeNull();
        await type(field, FIXTURE_OPEN_PASSWORD);
        await screen.findByText(PASSWORD_OPENED_NOTE[slug], undefined, {
          timeout: 15_000,
        });
        await pageReady();
      }, 60_000);

      it("its author's restrictions need the owner password, as everywhere", async () => {
        const fixture = AES256_BOTH_PASSWORDS_FIXTURE;
        const field = await passwordField(fixture.file);
        await type(field, FIXTURE_OPEN_PASSWORD);
        await screen.findByText(
          /That password opens this PDF, but it is not the owner password/,
          undefined,
          { timeout: 15_000 },
        );
        expect(
          screen.queryByRole("button", {
            name: /^(?:convert|render) 2 pages$/i,
          }),
        ).toBeNull();
        await type(field, fixture.owner);
        await screen.findByText(OWNER_OPENED_NOTE[slug], undefined, {
          timeout: 15_000,
        });
        await pageReady();
      }, 60_000);
    },
  );

  it("the withheld message keeps labels that hold their own 'and' or 'or' apart", () => {
    const words = ownerWithheldMessage({
      print: true,
      copy: false,
      modify: false,
      annotate: false,
      fillForms: false,
      accessibility: true,
      assemble: false,
    });
    expect(words).toContain(
      "copying text and images; changing the document; adding comments and annotations; filling in forms; and inserting, rotating or deleting pages",
    );
    // No such label: the plain list.
    expect(
      ownerWithheldMessage({
        print: false,
        copy: true,
        modify: false,
        annotate: true,
        fillForms: true,
        accessibility: true,
        assemble: true,
      }),
    ).toContain("printing and changing the document");
  });

  it("the password goes nowhere: no storage write, no request, nothing left in a field", async () => {
    await ownerOpens("rotate-pdf", AES256_NO_GRANT_FIXTURE);
    const typed = [AES256_NO_GRANT_FIXTURE.owner, "not-the-owner-password"];
    for (const value of typed) {
      expect(stored.some((s) => s.includes(value))).toBe(false);
      expect(fetched.some((u) => u.includes(value))).toBe(false);
      expect(document.body.innerHTML.includes(value)).toBe(false);
    }
    expect(window.location.href.includes(typed[0]!)).toBe(false);
  }, 60_000);
});
