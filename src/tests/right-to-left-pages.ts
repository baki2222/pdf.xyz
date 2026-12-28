/**
 * The recorded pages in Arabic, Hebrew, Persian and Urdu
 * (`fixtures/right-to-left`, whose README says how they were made): found by
 * walking the folder, so a page added there is in every test of them.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { PageRules } from "@/lib/workers/pdf-text/ruled";

const FOLDER = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "fixtures",
  "right-to-left",
);
const RECORDING = ".bbox.txt";

export interface RightToLeftPage {
  name: string;
  madeBy: "Chrome" | "Word" | "LibreOffice";
  language: string;
  holds: string;
  /** Every paragraph and cell as it was typed, in order. */
  typed: string[];
  /** Poppler's answer. */
  xhtml: string;
  /** Its answer to `-layout`. */
  layout: string;
  /** What page 1 draws, where it draws a table. */
  rules: ReadonlyMap<number, PageRules>;
}

/** What each writes as its Producer: a recording's own `<meta>` is cut out. */
const PRODUCER: Record<RightToLeftPage["madeBy"], string> = {
  Chrome: "Skia/PDF m149",
  Word: "Microsoft® Word for Microsoft 365",
  LibreOffice: "LibreOffice 7.4",
};

const read = (file: string) => readFileSync(path.join(FOLDER, file), "utf8");

export function rightToLeftPages(): RightToLeftPage[] {
  const about = JSON.parse(read("pages.json")) as Record<
    string,
    Omit<RightToLeftPage, "name" | "xhtml" | "layout" | "rules">
  >;
  const names = readdirSync(FOLDER)
    .filter((file) => file.endsWith(RECORDING))
    .map((file) => file.slice(0, -RECORDING.length))
    .sort();
  if (names.join() !== Object.keys(about).sort().join())
    throw new Error("pages.json does not name the recordings in its folder");
  return names.map((name) => {
    const lines = `${name}.lines.json`;
    return {
      name,
      ...about[name]!,
      xhtml: read(name + RECORDING).replace(
        "</title>\n",
        `$&<meta name="Producer" content="${PRODUCER[about[name]!.madeBy]}"/>\n`,
      ),
      layout: read(`${name}.layout.txt`),
      rules: new Map(
        existsSync(path.join(FOLDER, lines))
          ? [[1, JSON.parse(read(lines)) as PageRules]]
          : [],
      ),
    };
  });
}

/** One of them, by name. */
export function rightToLeftPage(name: string): RightToLeftPage {
  const page = rightToLeftPages().find((p) => p.name === name);
  if (!page) throw new Error(`no recording named ${name}`);
  return page;
}
