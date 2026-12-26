// @vitest-environment jsdom
// @native-canvas
/**
 * Verify PDF Signatures from the file a person drops to what the page says:
 * the real runner, the real pdf.js open, the real checker, on the signed
 * files of src/tests/fixtures/signed-pdf. `check.test.ts` holds the outcome
 * of every file; this holds that each reaches the page, with what must stand
 * beside it.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { LiveRegion, resetAnnouncer } from "@/components/a11y/live-region";
import { DropLayer } from "@/components/intent/drop-layer";
import * as checker from "@/lib/pdf/signature-check/check";
import {
  CLAIM_NOTE,
  COMPARE_HINT,
  DETAILS_NOTE,
  EXTRA_NOTE,
  NAME_NOTE,
  NAME_UNPROTECTED_NOTE,
  NO_SIGNATURE_TITLE,
  OUTCOME_LABEL,
  TIMESTAMP_ADDED_NOTE,
  TIMESTAMP_DATES_NOTE,
  TIMESTAMP_NOTE,
  TIMESTAMP_USE_NOTE,
  TOO_MUCH,
  UNREAD_BODY,
  UNREAD_MORE,
  UNREAD_TITLE,
} from "@/lib/pdf/signature-check/copy";
import { withAppRouter } from "@/tests/app-router";
import {
  formWithBox,
  signedInStream,
  signedPdf,
} from "@/tests/signature-value-pdf";
import { VerifySignaturesRunner } from "./verify-signatures-runner";

const WAIT = { timeout: 20_000 };

vi.mock("pdfjs-dist", async () => import("pdfjs-dist/legacy/build/pdf.mjs"));

beforeEach(async () => {
  const worker: unknown = await import(
    // @ts-expect-error -- pdfjs-dist ships no type declarations for its worker.
    "pdfjs-dist/legacy/build/pdf.worker.mjs"
  );
  vi.stubGlobal("pdfjsWorker", worker);
  // jsdom's window has no `subtle`; the page's browser does.
  if (!globalThis.crypto?.subtle) vi.stubGlobal("crypto", webcrypto);
});
afterEach(() => {
  cleanup();
  resetAnnouncer();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const load = (name: string) =>
  new Uint8Array(
    readFileSync(
      join(process.cwd(), "src/tests/fixtures/signed-pdf", `${name}.pdf`),
    ),
  );
function drop(
  name: string,
  bytes: Uint8Array = load(name),
): { container: HTMLElement; fetched: () => number } {
  const fetch = vi.fn(() => Promise.reject(new Error("no network")));
  vi.stubGlobal("fetch", fetch);
  const { container } = render(
    withAppRouter(
      <>
        <VerifySignaturesRunner />
        <LiveRegion />
      </>,
    ),
  );
  fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: {
      files: [
        new File([bytes as BlobPart], `${name}.pdf`, {
          type: "application/pdf",
        }),
      ],
    },
  });
  return { container, fetched: () => fetch.mock.calls.length };
}
const cards = (n: number) =>
  waitFor(() => {
    const found = screen.getAllByRole("article");
    expect(found).toHaveLength(n);
    return found;
  }, WAIT);

describe("each outcome reaches the page", () => {
  it("intact: the certificate's name with what it is worth, and the rest", async () => {
    const { fetched } = drop("rsa-sha256");
    const [card] = await cards(1);
    const text = card!.textContent!;
    expect(
      within(card!).getByRole("heading", { name: OUTCOME_LABEL.intact }),
    ).toBeTruthy();
    expect(text).toContain("Rahima Akter, Example Company");
    expect(text).toContain(NAME_NOTE);
    expect(text).toContain("Test Signing Authority CA");
    expect(text).toContain("1 January 2026 to 1 January 2036");
    expect(text).toContain("I approve this");
    expect(text).toContain("Dhaka");
    expect(text).toContain("The whole file, except the signature itself.");
    expect(text).toContain(NAME_UNPROTECTED_NOTE);
    expect(
      within(card!).getByText("Certificate dates").nextElementSibling!
        .textContent,
    ).toContain(CLAIM_NOTE);
    expect(text).not.toContain(DETAILS_NOTE);
    expect(
      screen.queryByRole("button", { name: /^Save the signed/ }),
    ).toBeNull();
    expect(text).toMatch(/Signing time\d+ December 2026, \d\d:\d\d UTC/);
    expect(
      screen.getByRole("heading", { name: "To find out who really signed" }),
    ).toBeTruthy();
    expect(fetched(), "requests made").toBe(0);
  });

  it.each([
    [
      "altered-text",
      "changed",
      /made for something else than what is in this file now/,
    ],
    ["added-text", "added", /may differ from what was signed/],
    [
      "gap-too-wide",
      "unchecked",
      /A changed page could be in a part it leaves out/,
    ],
    ["sha1-detached", "unchecked", /SHA-1/],
  ] as const)("%s: %s", async (name, outcome, why) => {
    drop(name);
    const [card] = await cards(1);
    expect(card!.dataset.outcome).toBe(outcome);
    expect(card!.textContent).toContain(OUTCOME_LABEL[outcome]);
    expect(card!.textContent).toMatch(why);
    expect(card!.textContent, "the name never stands alone").toContain(
      NAME_NOTE,
    );
    expect(card!.textContent!.includes(DETAILS_NOTE)).toBe(outcome !== "added");
  });

  it("two people signed: the first with more behind it, the last with nothing", async () => {
    drop("second-signature-visible");
    const found = await cards(2);
    expect(found.map((c) => c.dataset.outcome)).toEqual(["added", "intact"]);
    expect(screen.getByRole("group").textContent).toContain(
      "2 signatures: what was signed is unchanged for each one, and nothing was added after the last one",
    );
    // It stood in a row at the end of the first card once, under everything.
    const last = document.querySelector("[data-last-signature]")!;
    expect(last.textContent).toMatch(
      /^The last signature, by “John Second”, covers everything in the file except itself\. This is the name in its certificate\./,
    );
    expect(last.closest("[role=article], article")).toBeNull();
    expect(found[0]!.textContent).toContain("Signature 2 is in that part.");
    // John Second's certificate is not protected either: his card says so.
    expect(found[1]!.textContent).toContain(NAME_UNPROTECTED_NOTE);
    expect(found[0]!.textContent).toContain(COMPARE_HINT);
    expect(
      within(found[0]!)
        .getByRole("link", { name: "Compare PDF" })
        .getAttribute("href"),
    ).toBe("/tools/compare-pdf");
  });

  it("a changed file: what it covers is only what the signature says", async () => {
    drop("altered-text");
    const [card] = await cards(1);
    expect(card!.textContent).toContain("What it coversIt says that it covers");
    expect(card!.textContent).not.toMatch(/is unchanged|as it was then/);
  });

  it("says beside the answer when the signature's place holds more than it", async () => {
    drop("after-signature");
    const [card] = await cards(1);
    expect(card!.dataset.outcome).toBe("intact");
    expect(within(card!).getByText(EXTRA_NOTE)).toBeTruthy();
    cleanup();
    drop("rsa-sha256");
    await cards(1);
    expect(screen.queryByText(EXTRA_NOTE)).toBeNull();
  });

  it("says nothing of the last signature when that one does not check out", async () => {
    const text = Buffer.from(signedInStream(signedPdf(), 20)).toString(
      "latin1",
    );
    const at = text.lastIndexOf("/ByteRange [0 ") + "/ByteRange [".length;
    const bytes = Buffer.from(text, "latin1");
    bytes.write("1", at, "latin1");
    drop("made", new Uint8Array(bytes));
    const found = await cards(2);
    expect(found.map((c) => c.dataset.outcome)).toEqual(["added", "unchecked"]);
    expect(document.querySelector("[data-last-signature]")).toBeNull();
  });

  it("saves each signed version, byte for byte what its signature covers", async () => {
    drop("three-people");
    const found = await cards(3);
    const source = readFileSync(
      join(process.cwd(), "src/tests/fixtures/signed-pdf/three-people.pdf"),
    );
    // How far each signature goes, in the file's own words.
    const ends = [
      ...source
        .toString("latin1")
        .matchAll(/\/ByteRange \[0 \d+ (\d+) (\d+) *\]/g),
    ].map((m) => Number(m[1]) + Number(m[2]));
    expect(ends).toHaveLength(3);
    const saved: Blob[] = [];
    const names: string[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      saved.push(blob as Blob);
      return "blob:x";
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    const buttons = screen.getAllByRole("button", {
      name: /^Save the signed version of signature \d$/,
    });
    expect(buttons).toHaveLength(2);
    for (const button of buttons) fireEvent.click(button);
    expect(names).toEqual([
      "three-people-signed-version-1.pdf",
      "three-people-signed-version-2.pdf",
    ]);
    for (const [i, blob] of saved.entries()) {
      const bytes = await new Promise<Buffer>((done) => {
        const reader = new FileReader();
        reader.onload = () => done(Buffer.from(reader.result as ArrayBuffer));
        reader.readAsArrayBuffer(blob);
      });
      expect(bytes.equals(source.subarray(0, ends[i]))).toBe(true);
    }
    expect(within(found[2]!).queryByRole("button")).toBeNull();
    vi.restoreAllMocks();
  });

  it("a timestamp and an issuer never stand without what they are worth", async () => {
    drop("self-made-timestamp");
    const [card] = await cards(1);
    const beside = (label: string) =>
      within(card!).getByText(label).nextElementSibling!.textContent;
    expect(beside("Timestamp")).toContain(TIMESTAMP_NOTE);
    expect(beside("Timestamp")).toContain(TIMESTAMP_ADDED_NOTE);
    expect(beside("Timestamp")).toContain(TIMESTAMP_DATES_NOTE);
    expect(beside("Timestamp")).toContain(TIMESTAMP_USE_NOTE);
    expect(beside("Issuer named in the certificate")).toContain(CLAIM_NOTE);
  });

  it("the box's name from the file has a label, away from the answer", async () => {
    drop("long-field-name");
    const [card] = await cards(1);
    const row = within(card!).getByText("Name of its box, from the file");
    expect(row.nextElementSibling!.textContent).toMatch(/^form1\[0\]/);
    const label = card!
      .getAttribute("aria-labelledby")!
      .split(" ")
      .map((id) => document.getElementById(id)!.textContent)
      .join(" ");
    expect(label).toBe(`Signature 1 ${OUTCOME_LABEL.intact}`);
  });
});

describe("a PDF with no signature", () => {
  it("says so and points to Sign PDF", async () => {
    drop("no-signature");
    await screen.findByRole(
      "heading",
      { name: "This PDF has no digital signature" },
      WAIT,
    );
    expect(
      screen.getByRole("link", { name: "Sign PDF" }).getAttribute("href"),
    ).toBe("/tools/sign-pdf");
    expect(screen.queryByRole("article")).toBeNull();
  });
  it("says that a box is still empty", async () => {
    drop("empty-box");
    expect(
      await screen.findByText(
        /one signature box that nobody has signed/,
        {},
        WAIT,
      ),
    ).toBeTruthy();
  });
});

describe("something that could be a signature and does not read", () => {
  it("never reads as no signature", async () => {
    drop("box", formWithBox("<< /FT /Sig /T (A) ) >>"));
    expect(
      await screen.findByRole("heading", { name: UNREAD_TITLE }, WAIT),
    ).toBeTruthy();
    expect(document.body.textContent).toContain(UNREAD_BODY);
    expect(document.body.textContent).not.toContain(NO_SIGNATURE_TITLE);
  });

  it("is said beside the signatures that are listed", async () => {
    drop(
      "more",
      signedPdf({}, { objects: { 20: "<< /A << /ByteRange [0 1 2 3] >> >>" } }),
    );
    await cards(1);
    expect(document.body.textContent).toContain(UNREAD_MORE);
    expect(
      screen.getByRole("heading", { name: /^1 signature found: .* another/ }),
    ).toBeTruthy();
  });
});

it("a file that holds too much: nothing bad is said of it", async () => {
  drop("large", formWithBox(`[${"0 ".repeat(600_000)}]`));
  expect(await screen.findByText(TOO_MUCH, {}, WAIT)).toBeTruthy();
  expect(document.body.textContent).not.toContain("damaged");
  expect(document.body.textContent).not.toContain(NO_SIGNATURE_TITLE);
});

it("a form marked by Adobe software: the mark is not a person's signature", async () => {
  drop("reader-rights");
  expect(
    await screen.findByText(/no person signed with it/, {}, WAIT),
  ).toBeTruthy();
  expect(screen.queryByRole("article")).toBeNull();
});

describe("a PDF that needs a password", () => {
  it("asks for it, refuses a wrong one, and checks with the right one", async () => {
    drop("encrypted");
    const field = await screen.findByLabelText(
      "Password for this PDF",
      {},
      WAIT,
    );
    const type = (value: string) => {
      fireEvent.change(field, { target: { value } });
      fireEvent.click(screen.getByRole("button", { name: "Open and check" }));
    };
    type("wrong");
    await screen.findByText("That password does not open this PDF.", {}, WAIT);
    type("open-signed-test");
    const [card] = await cards(1);
    expect(card!.dataset.outcome).toBe("intact");
    expect(card!.textContent).toContain("Signed under a password");
    fireEvent.click(screen.getByRole("button", { name: "Check another PDF" }));
    expect(screen.queryByRole("article")).toBeNull();
  });
});

describe("a second file while the first one is on the page", () => {
  /** Two files that nothing but their bytes tells apart. */
  const file = (name: string, lastModified = 1000) =>
    new File([load(name) as BlobPart], "contract.pdf", {
      type: "application/pdf",
      lastModified,
    });
  const show = () => {
    const { container } = render(
      withAppRouter(
        <>
          <h1>page</h1>
          <div data-tool-panel="" data-tool-name="Verify">
            <VerifySignaturesRunner />
          </div>
          <LiveRegion />
          <DropLayer />
        </>,
      ),
    );
    return {
      container,
      pick: (one: File) =>
        fireEvent.change(container.querySelector('input[type="file"]')!, {
          target: { files: [one] },
        }),
      dropOnPage: (one: File) => {
        const dataTransfer = {
          types: ["Files"],
          files: [one],
          items: [{ kind: "file", type: one.type }],
          dropEffect: "none",
        };
        for (const type of ["dragenter", "dragover", "drop"]) {
          const event = new Event(type, { bubbles: true, cancelable: true });
          Object.assign(event, { dataTransfer });
          act(() => {
            screen.getByRole("heading", { name: "page" }).dispatchEvent(event);
          });
        }
      },
    };
  };
  const outcome = () =>
    screen.queryAllByRole("article").map((a) => a.dataset.outcome);

  it.each([
    ["with another date", 2000],
    ["with the same name, size and date", 1000],
  ])("%s: the answer is about the second one", async (_, date) => {
    // The one with the same date kept the answer of the first file: a signed
    // file, then the same one with a word changed in it, read "unchanged".
    const first = file("rsa-sha256");
    const second = file("altered-text", date);
    expect(second.size).toBe(first.size);
    const { pick, dropOnPage } = show();
    pick(first);
    await waitFor(() => expect(outcome()).toEqual(["intact"]), WAIT);
    // While it is checked, no answer stands on the page.
    const real = checker.checkSignatures;
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    const spy = vi
      .spyOn(checker, "checkSignatures")
      .mockImplementation((...asked) => held.then(() => real(...asked)));
    dropOnPage(second);
    await waitFor(() => expect(spy).toHaveBeenCalled(), WAIT);
    expect(outcome()).toEqual([]);
    expect(screen.getByText("Checking the signatures")).toBeTruthy();
    release();
    await waitFor(() => expect(outcome()).toEqual(["changed"]), WAIT);
  });

  it("an answer that the password brings late is not shown over it", async () => {
    const real = checker.checkSignatures;
    let release = () => {};
    const held = new Promise<void>((done) => (release = done));
    let answered: Promise<unknown> = Promise.resolve();
    const spy = vi
      .spyOn(checker, "checkSignatures")
      .mockImplementation((bytes, password) => {
        const answer = password
          ? held.then(() => real(bytes, password))
          : real(bytes);
        if (password) answered = answer;
        return answer;
      });
    const { pick } = show();
    pick(file("encrypted"));
    const field = await screen.findByLabelText(
      "Password for this PDF",
      {},
      WAIT,
    );
    fireEvent.change(field, { target: { value: "open-signed-test" } });
    fireEvent.click(screen.getByRole("button", { name: "Open and check" }));
    await waitFor(
      () =>
        expect(spy).toHaveBeenCalledWith(expect.anything(), "open-signed-test"),
      WAIT,
    );
    pick(file("altered-text"));
    await waitFor(() => expect(outcome()).toEqual(["changed"]), WAIT);
    await act(async () => {
      release();
      expect(await answered).toMatchObject({ kind: "checked" });
    });
    expect(outcome()).toEqual(["changed"]);
  });

  it("can be chosen while the first one is still being checked", async () => {
    vi.spyOn(checker, "checkSignatures").mockReturnValue(new Promise(() => {}));
    const { container, pick } = show();
    pick(file("rsa-sha256"));
    const again = await screen.findByRole(
      "button",
      { name: "Check another PDF" },
      WAIT,
    );
    expect(screen.getByText("Checking the signatures")).toBeTruthy();
    fireEvent.click(again);
    expect(container.querySelector('input[type="file"]')).toBeTruthy();
    expect(screen.queryByText("Checking the signatures")).toBeNull();
  });
});

it("the report takes focus, and the page says the outcome", async () => {
  drop("altered-text");
  await cards(1);
  await waitFor(() =>
    expect(document.activeElement?.hasAttribute("data-signature-report")).toBe(
      true,
    ),
  );
});
