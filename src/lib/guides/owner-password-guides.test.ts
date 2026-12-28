import { describe, expect, it } from "vitest";
import {
  OWNER_PASSWORD_LABEL,
  OWNER_PASSWORD_TOOLS,
  PDF_PASSWORD_LABEL,
} from "@/lib/pdf/owner-password-copy";
import { guides } from "./catalog";

/**
 * A guide to a tool that takes a PDF's password on its page may not send its
 * reader away to unlock the file. On 2026-12-28 (organize-4, pictures-6)
 * eight tools got the field, their own pages were corrected, and two guides
 * went on answering "No. Remove the protection first" and "it asks you to
 * unlock it first": `encryption-claims.test.ts` reads tool pages only.
 */
const ASKS = /password[- ]protected|\blocked\b|\bencrypted\b/i;
const NAMES_FIELD = new RegExp(
  `(?:${OWNER_PASSWORD_LABEL}|${PDF_PASSWORD_LABEL}) field`,
);

interface Answer {
  guide: string;
  question: string;
  answer: string;
}

/** The questions about locked PDFs in guides to the tools with the field. */
const answers: Answer[] = guides
  .filter((g) =>
    (OWNER_PASSWORD_TOOLS as readonly string[]).includes(g.tools[0] ?? ""),
  )
  .flatMap((g) =>
    g.faq
      .filter((f) => ASKS.test(f.question))
      .map(({ question, answer }) => ({ guide: g.slug, question, answer })),
  );

const sentAway = (list: readonly Answer[]) =>
  list
    .filter(({ answer }) => !NAMES_FIELD.test(answer))
    .map(({ guide, question }) => `${guide}: ${question}`);

describe("guides to the tools that take a password on their page", () => {
  it("name the field when they answer a question about a locked PDF", () => {
    expect(sentAway(answers)).toEqual([]);
  });

  it("health: the questions are found", () => {
    expect(answers.length).toBeGreaterThanOrEqual(3);
  });

  it("control: both shipped answers are caught", () => {
    const shipped = [
      "No. A PDF that needs a password to open is refused, and so is one that opens without a password but whose author restricted changes. Remove the protection first, with the password, and then split the unprotected copy.",
      "Not one that needs a password to open: it stops while loading and asks you to unlock it first.",
    ].map((answer) => ({ guide: "g", question: "q", answer }));
    expect(sentAway(shipped)).toHaveLength(2);
  });
});
