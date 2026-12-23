// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import {
  ENCRYPTED_PDF_MESSAGES,
  UNLOCK_TOOL_HREF,
  UNLOCK_TOOL_NAME,
} from "@/lib/pdf/encryption";
import { PdfEncryptedError, UNREADABLE_PDF_MESSAGE } from "@/lib/pdf/engine";
import { ErrorNote, PART_LOAD_FAILED, errorMessage } from "./runner-kit";

/**
 * An encrypted-file error sent the user to "Unlock PDF" as a name to go and
 * find. What the user reads is the rendered note, so this renders it: every
 * encrypted-file sentence, through the same `errorMessage` the runners use,
 * must arrive with a working link to the tool it names.
 */
afterEach(cleanup);

describe("ErrorNote offers the way out of an encrypted-file error", () => {
  const messages = [
    ...ENCRYPTED_PDF_MESSAGES,
    // The overlay loader's variant of the same verdicts.
    ...ENCRYPTED_PDF_MESSAGES.map((m) =>
      m.replace(/^This PDF/, "The overlay PDF"),
    ),
  ];

  it.each(messages)("%s", (message) => {
    const verdictMessage = errorMessage(new PdfEncryptedError(null, message));
    render(<ErrorNote message={verdictMessage} />);
    const link = screen.getByRole("link", { name: `Open ${UNLOCK_TOOL_NAME}` });
    expect(link.getAttribute("href")).toBe(UNLOCK_TOOL_HREF);
  });

  it("control: an unrelated error carries no link", () => {
    render(<ErrorNote message={UNREADABLE_PDF_MESSAGE} />);
    expect(screen.queryByRole("link")).toBeNull();
  });
});

/**
 * A script a step needs is fetched when the step runs. When it did not come,
 * the alert was webpack's own text, a chunk number and an address (seen on a
 * batch of three in Rotate PDF and on a file picked in Watermark, 2026-12-23).
 */
describe("a script that did not download", () => {
  it.each([
    "Loading chunk 3108 failed.\n(error: https://pdf.xyz/_next/static/chunks/3108.fac5cadd.js)",
    'Setting up fake worker failed: "Failed to fetch dynamically imported module: https://pdf.xyz/_next/static/media/pdf.worker.min.mjs".',
  ])("%s", (raw) => {
    expect(errorMessage(new Error(raw))).toBe(PART_LOAD_FAILED);
  });

  it("control: any other error keeps its own words", () => {
    expect(errorMessage(new Error("Page 9 is not in this file."))).toBe(
      "Page 9 is not in this file.",
    );
    expect(errorMessage(null)).toMatch(/something went wrong/i);
  });
});
