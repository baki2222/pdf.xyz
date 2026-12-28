// @vitest-environment jsdom
/**
 * The result says what the PDF shows as an empty box (2026-12-28), in each
 * place Text to PDF and Markdown to PDF end: one text, one Markdown file,
 * several files, and several files in one PDF. Until then one emoji ended the
 * run in an error and there was no result.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { resetAnnouncer } from "@/components/a11y/live-region";
import { withAppRouter } from "@/tests/app-router";
import { MarkdownToPdfRunner } from "./markdown-to-pdf-runner";
import { TextToPdfRunner } from "./text-to-pdf-runner";

const WAIT_MS = 10_000;
const ROCKET = String.fromCodePoint(0x1f680);
const NOTE = new RegExp(`2 characters have no shape in our fonts.*${ROCKET}`);

beforeEach(() => {
  window.localStorage.clear();
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  resetAnnouncer();
  vi.restoreAllMocks();
});

const found = (what: RegExp) =>
  screen.findByText(what, undefined, { timeout: WAIT_MS });

describe("a result names what it could not draw", () => {
  it.each([
    ["Text to PDF", <TextToPdfRunner key="t" />, /plain text here/],
    ["Markdown to PDF", <MarkdownToPdfRunner key="m" />, /paste Markdown/],
  ])("%s, one text", async (_name, runner, box) => {
    render(withAppRouter(runner));
    fireEvent.change(await screen.findByPlaceholderText(box), {
      target: { value: `Go ${ROCKET} and ${ROCKET}` },
    });
    fireEvent.click(screen.getByRole("button", { name: /create pdf/i }));
    await found(/PDF created/);
    expect(screen.getAllByText(NOTE).length).toBeGreaterThan(0);
  });

  it("CONTROL: a text drawn whole has no note", async () => {
    render(withAppRouter(<TextToPdfRunner />));
    fireEvent.change(await screen.findByPlaceholderText(/plain text here/), {
      target: { value: "Go and go" },
    });
    fireEvent.click(screen.getByRole("button", { name: /create pdf/i }));
    await found(/PDF created/);
    expect(screen.queryByText(/no shape in our fonts/)).toBeNull();
  });

  const twoFiles = async () => {
    const { container } = render(withAppRouter(<TextToPdfRunner />));
    fireEvent.change(container.querySelector('input[type="file"]')!, {
      target: {
        files: [
          new File([`a ${ROCKET} ${ROCKET}`], "a.txt", { type: "text/plain" }),
          new File(["plain"], "b.txt", { type: "text/plain" }),
        ],
      },
    });
  };

  it("several files: on the row it belongs to", async () => {
    await twoFiles();
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: /convert 2 text files/i },
        { timeout: WAIT_MS },
      ),
    );
    expect(await found(NOTE)).toBeTruthy();
  });

  it("several files in one PDF: under the result", async () => {
    await twoFiles();
    fireEvent.click(
      await screen.findByRole(
        "button",
        { name: "One combined PDF" },
        { timeout: WAIT_MS },
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: /combine into one/i }));
    await waitFor(() => expect(screen.getByText(NOTE)).toBeTruthy(), {
      timeout: WAIT_MS,
    });
  });
});
