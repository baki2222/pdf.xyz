/** Request Signatures' size limits, for its readers here and in a child. */
export const SIGNATURE_REQUEST_LIMITS = {
  maxInputBytes: 100 * 1024 * 1024,
  maxOutputBytes: 100 * 1024 * 1024,
} as const;

/**
 * What a child may say of a PDF's pages and boxes (`../isolate`). The daemon
 * parses that answer on its own thread, so it is held to a size no crafted
 * file can choose: at most this many entries of each kind, each under about
 * 80 bytes of JSON. The longest PDF we have measured had 20,000 pages.
 */
export const SIGNATURE_GEOMETRY_LIMITS = {
  maxPages: 100_000,
  maxFieldNames: 100_000,
  maxBytes: 16 * 1024 * 1024,
} as const;

export const TOO_MANY_PAGES_TO_SIGN =
  "This PDF has more pages or form fields than our server can prepare for signing. Take out the pages to sign with Split PDF, then prepare those.";
