// @vitest-environment jsdom
// @native-canvas
/**
 * A box from Find that covers more than the match says so: in the review list
 * before anything is redacted, and beside the result, whichever way was chosen.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { resetAnnouncer } from "@/components/a11y/live-region";
import { getToolContent } from "@/lib/tools/content";
import { redactPage } from "@/tests/redact-page";
import { withAppRouter } from "@/tests/app-router";
import { RedactEditor, redactRunnerDeps } from "./redact-runner";

const realRedact = redactRunnerDeps.redact;
beforeEach(() => {
  redactRunnerDeps.redact = async (bytes, { rects }) => ({
    bytes,
    pageCount: 1,
    redactionCount: rects.length,
    totalImageBytes: 0,
    flattenedPages: [1],
    undecodedImages: 0,
  });
  URL.createObjectURL = vi.fn(() => "blob:redact-test");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  redactRunnerDeps.redact = realRedact;
  cleanup();
  resetAnnouncer();
  vi.restoreAllMocks();
});

/** "card" on a line, in a font that names its letters as given. */
async function open(names: string) {
  const bytes = await redactPage("BT /N 12 Tf 30 50 Td (abcd) Tj ET", {
    resources: ({ context }) => ({
      Font: {
        N: {
          Type: "Font",
          Subtype: "Type1",
          BaseFont: "Helvetica",
          Encoding: "WinAnsiEncoding",
          ToUnicode: context.register(
            context.stream(
              "/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n" +
                "1 begincodespacerange <00> <FF> endcodespacerange\n" +
                `4 beginbfchar ${names} endbfchar\nendcmap end end`,
            ),
          ),
        },
      },
    }),
  });
  render(
    withAppRouter(
      <RedactEditor
        pdf={{
          file: new File([new Uint8Array(bytes)], "a.pdf"),
          bytes,
          pageCount: 1,
          rotations: [0],
          digitalSignatures: 0,
        }}
        onReset={() => {}}
      />,
    ),
  );
  await screen.findByText(/^Page 1 is 400 × 100 pt$/);
}
async function find(query: string) {
  fireEvent.change(screen.getByLabelText("Search the text"), {
    target: { value: query },
  });
  fireEvent.click(screen.getByRole("button", { name: "Find" }));
  await screen.findByText(/^Review · /, {}, { timeout: 15000 });
}
const COVERS = "Covers more of its line";
const NOTICE = /more of the line is covered than you chose/;

it.each(["Flatten every page", "Remove text under boxes"])(
  "%s: says that more of the line is covered",
  async (method) => {
    // Hebrew letters: the line is read from its right end.
    await open("<61> <05d0> <62> <05d1> <63> <05d2> <64> <05d3>");
    await find("\u05d1");
    expect(screen.getByText(COVERS)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: method }));
    fireEvent.click(screen.getByRole("button", { name: /Redact PDF/ }));
    expect(
      await screen.findByText(NOTICE, {}, { timeout: 15000 }),
    ).toBeTruthy();
  },
  30_000,
);

it("says nothing where the box covers the match alone", async () => {
  await open("<61> <0061> <62> <0062> <63> <0063> <64> <0064>");
  await find("b");
  expect(screen.queryByText(COVERS)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Redact PDF/ }));
  await screen.findByRole("button", { name: "Download redacted PDF" });
  expect(screen.queryByText(NOTICE)).toBeNull();
}, 30_000);

it("is called on the page what the list calls it", () => {
  expect(JSON.stringify(getToolContent("redact-pdf")?.faqs)).toContain(COVERS);
});
