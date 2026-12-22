/**
 * The password-locked legacy .doc files and their unlocked twins
 * (`doc-locked-fixtures/PROVENANCE.txt`): one pair written by Microsoft Word,
 * whose WordDocument stream sits in ordinary sectors, and one by LibreOffice,
 * whose stream sits in the mini stream. Read by the unit tests, the in-image
 * proof and the production proof (audit wave 2 word-to-pdf#8).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const DIR = join(process.cwd(), "src", "tests", "doc-locked-fixtures");

export const DOC_FIXTURE_WORD = "LOCKEDDOC";

export const DOC_FIXTURES = [
  { name: "word-locked.doc", locked: true },
  { name: "word-open.doc", locked: false },
  { name: "libreoffice-locked.doc", locked: true },
  { name: "libreoffice-open.doc", locked: false },
] as const;

export function docFixture(
  name: (typeof DOC_FIXTURES)[number]["name"],
): Uint8Array {
  return new Uint8Array(readFileSync(join(DIR, name)));
}
