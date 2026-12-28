// A leaf: it imports nothing, so a tool's page copy (server) and the field
// itself (`src/components/tools/runner/owner-password.tsx`, a lazy chunk)
// name the field the same way without either carrying the other.
/**
 * The tools whose refusal of a restricted PDF carries the owner-password
 * field (competitor-audit backlog #11), by catalogue slug.
 */
export const OWNER_PASSWORD_TOOLS = [
  "merge-pdf",
  "extract-pages",
  "remove-pages",
  "rotate-pdf",
  "extract-images",
  "split-pdf",
  "organize-pages",
  "n-up-pdf",
  "booklet-pdf",
  "split-pdf-pages-in-half",
  "pdf-to-jpg",
  "pdf-to-png",
  "pdf-to-tiff",
] as const;

export type OwnerPasswordTool = (typeof OWNER_PASSWORD_TOOLS)[number];

/** The field's label, as the page copy quotes it. */
export const OWNER_PASSWORD_LABEL = "Owner password";

/** Its button. */
export const OWNER_PASSWORD_BUTTON = "Use owner password";

/**
 * The same field in the tools that draw pictures of the pages. They open a
 * file that only restricts printing or copying, so what they stop is a file
 * that needs a password to open, and that is the password most people have.
 */
export const PDF_PASSWORD_LABEL = "PDF password";
export const PDF_PASSWORD_BUTTON = "Open with password";
