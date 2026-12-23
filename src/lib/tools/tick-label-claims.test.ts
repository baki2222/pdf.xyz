// @vitest-environment node
/**
 * A page that tells the reader to tick a box names a checkbox that exists.
 *
 * OCR PDF's panel had one checkbox, "Skip pages that already have text", until
 * 2026-09-27, when it was replaced by "Redo existing OCR" (off by default:
 * skipping text pages became the engine's default). The page went on telling
 * readers to "tick Skip pages that already have text", twice, one of them in
 * the HowTo structured data. The old label survived only in a source comment,
 * so a reader looked for a control that did not exist, and one who ticked the
 * only box there asked for the opposite. Found by a verifier at 028d3a10.
 *
 * This ties the copy to the controls, over what each page SERVES: wherever a
 * served field says "tick" or "untick" followed by a quoted name or a
 * capitalised one, that name must be the label of a checkbox some component
 * renders. The labels are DISCOVERED, never typed: every `type="checkbox"`
 * under src/components is walked to its enclosing `<label>`, whose JSX text
 * fragments are its name; a label that renders a `{label}` prop belongs to a
 * wrapper component, and every `label="…"` passed to that component is taken.
 * A checkbox with no enclosing `<label>` is fatal, not skipped.
 *
 * An unquoted name has no closing mark, so the claim is satisfied by its
 * longest leading run of two or more words that is a whole label ("Tick
 * Redo existing OCR only when…" → "Redo existing OCR").
 *
 * WHAT THIS DOES NOT SEE: a label named without "tick" ("turn on Skip…",
 * "check the box"), a one-word label named unquoted, and a label that exists
 * on a DIFFERENT tool's panel — the set is every checkbox, not this page's.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { tools } from "./catalog";
import type { Tool } from "./types";
import { withoutComments } from "./copy-surface";
import {
  pageDescription,
  pageFaq,
  pageIntro,
  pageSteps,
  pageUseCases,
  stepText,
} from "./page-copy";

const ROOT = process.cwd();

function sourceFiles(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(
    (entry) => {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) return sourceFiles(rel);
      return /\.tsx$/.test(entry.name) && !/\.test\.tsx$/.test(entry.name)
        ? [rel]
        : [];
    },
  );
}

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/**
 * The text a slice of TSX renders: its JSX text fragments, split at every
 * `{…}`, plus the string literals inside those expressions (`{checked ?
 * "Checked" : "Unchecked"}`). An attribute value (`className="…"`) follows
 * `=` and is not taken.
 */
function textFragments(jsx: string): string[] {
  return [
    ...[...jsx.matchAll(/>([^<>]*)</g)].flatMap((m) =>
      m[1]!.split(/\{[^}]*\}/),
    ),
    ...[...jsx.matchAll(/(?<![=\w])"([^"\n]+)"/g)].map((m) => m[1]!),
  ]
    .map(squash)
    .filter((s) => /[A-Za-z]/.test(s));
}

interface Checkbox {
  file: string;
  labels: string[];
}

const SOURCES = new Map(
  sourceFiles("src/components").map((file) => [
    file,
    withoutComments(readFileSync(path.join(ROOT, file), "utf8")),
  ]),
);

/**
 * The modules a list-driven checkbox maps over (`import { LIST } from "…"`
 * where the file renders `LIST.map(…)` and a `{x.label}` box), loaded so the
 * walk below reads the labels the component renders, not a typed copy.
 */
const LIST_MODULES = new Map<string, Record<string, unknown>>();
/** A name rendered from a constant: `>{SOME_LABEL}<`. */
const NAME_CONSTANT = />\s*\{\s*([A-Z][A-Z0-9_]*_LABEL)\s*\}\s*</g;
/** The `@/lib` module a file imports `name` from. */
const importOf = (code: string, name: string): string | undefined =>
  new RegExp(
    `import\\s*\\{[^}]*\\b${name}\\b[^}]*\\}\\s*from\\s*"(@/lib/[^"]+)"`,
  ).exec(code)?.[1];
for (const code of SOURCES.values()) {
  if (!/type="checkbox"/.test(code)) continue;
  // A box named by an imported constant (`{OCR_CLEAN_LABEL}`).
  for (const use of code.matchAll(NAME_CONSTANT)) {
    const spec = importOf(code, use[1]!);
    if (spec && !LIST_MODULES.has(spec))
      LIST_MODULES.set(
        spec,
        (await import(/* @vite-ignore */ spec)) as Record<string, unknown>,
      );
  }
  if (!/\{\s*\w+\.label\s*\}/.test(code)) continue;
  for (const use of code.matchAll(/\b([A-Z][A-Z0-9_]*)\.map\(\(/g)) {
    const spec = new RegExp(
      `import\\s*\\{[^}]*\\b${use[1]}\\b[^}]*\\}\\s*from\\s*"(@/lib/[^"]+)"`,
    ).exec(code)?.[1];
    if (spec && !LIST_MODULES.has(spec))
      LIST_MODULES.set(
        spec,
        (await import(/* @vite-ignore */ spec)) as Record<string, unknown>,
      );
  }
}

/** Every checkbox a component renders, and the names it can carry. */
function checkboxes(): Checkbox[] {
  const found: Checkbox[] = [];
  for (const [file, code] of SOURCES) {
    for (const m of code.matchAll(/type="checkbox"/g)) {
      const start = code.lastIndexOf("<label", m.index);
      const end = code.indexOf("</label>", m.index);
      if (
        start < 0 ||
        end < 0 ||
        code.slice(start, m.index).includes("</label>")
      )
        throw new Error(`${file}: a checkbox with no enclosing <label>`);
      const block = code.slice(start, end + "</label>".length);
      const labels = textFragments(block);
      for (const use of block.matchAll(NAME_CONSTANT)) {
        const from = importOf(code, use[1]!);
        const value = from ? LIST_MODULES.get(from)?.[use[1]!] : undefined;
        if (typeof value !== "string")
          throw new Error(`${file}: cannot read the label ${use[1]}`);
        labels.push(squash(value));
      }
      // A list-driven box: `{LIST.map((item) => … <label>…{item.label}…`.
      // Its names are the `label`s of the list it maps, read from the module
      // the component imports it from — the same values it renders.
      const member = /\{\s*(\w+)\.label\s*\}/.exec(block)?.[1];
      if (member) {
        const mapped = [
          ...code
            .slice(0, m.index)
            .matchAll(
              new RegExp(
                `\\b([A-Z][A-Z0-9_]*)\\.map\\(\\(\\s*${member}\\b`,
                "g",
              ),
            ),
        ].pop()?.[1];
        if (!mapped)
          throw new Error(`${file}: {${member}.label} with no list it maps`);
        const from = new RegExp(
          `import\\s*\\{[^}]*\\b${mapped}\\b[^}]*\\}\\s*from\\s*"([^"]+)"`,
        ).exec(code)?.[1];
        const list = from ? LIST_MODULES.get(from)?.[mapped] : undefined;
        if (!Array.isArray(list))
          throw new Error(`${file}: cannot read the list ${mapped} it maps`);
        for (const entry of list as { label?: unknown }[])
          if (typeof entry.label === "string") labels.push(squash(entry.label));
      }
      if (/\{\s*label\s*\}/.test(block)) {
        // A wrapper: its name is whatever each caller passes as `label`.
        const fn = [
          ...code.slice(0, m.index).matchAll(/\bfunction\s+([A-Z]\w*)/g),
        ].pop()?.[1];
        if (!fn)
          throw new Error(`${file}: a {label} checkbox outside a component`);
        for (const other of SOURCES.values())
          for (const use of other.matchAll(new RegExp(`<${fn}\\b`, "g"))) {
            const tail = other.slice(use.index);
            const props = tail.slice(0, tail.search(/\/>|<\//));
            const label = /\blabel="([^"]+)"/.exec(props)?.[1];
            if (label) labels.push(squash(label));
          }
      }
      found.push({ file, labels });
    }
  }
  return found;
}

const CHECKBOXES = checkboxes();
const LABELS: ReadonlySet<string> = new Set(
  CHECKBOXES.flatMap((c) => c.labels),
);

/** Every string the page serves, one field each. */
function servedFields(tool: Tool): string[] {
  return [
    pageDescription(tool),
    ...pageIntro(tool),
    ...pageUseCases(tool).flatMap((u) => [u.title, u.body]),
    ...pageSteps(tool).map(stepText),
    ...pageFaq(tool).flatMap((f) => [f.question, f.answer]),
  ];
}

const TICK =
  /\b(?:[Uu]nt|[Tt])ick\s+(?:“([^”]+)”|"([^"]+)"|([A-Z][^.,;:!?“”"()]*))/g;

/** The names a field tells the reader to tick, as written. */
function tickClaims(field: string): string[] {
  return [...field.matchAll(TICK)].map((m) => squash(m[1] ?? m[2] ?? m[3]!));
}

function namesACheckbox(claim: string, quoted: boolean): boolean {
  if (quoted) return LABELS.has(claim);
  const words = claim.split(" ");
  for (let k = words.length; k >= 2; k--)
    if (LABELS.has(words.slice(0, k).join(" "))) return true;
  return false;
}

/** The names in a field that no checkbox carries. */
function unknownTicks(field: string): string[] {
  return [...field.matchAll(TICK)]
    .filter((m) => !namesACheckbox(squash(m[1] ?? m[2] ?? m[3]!), !m[3]))
    .map((m) => m[0]);
}

function offenders(): string[] {
  return tools.flatMap((tool) =>
    servedFields(tool)
      .flatMap(unknownTicks)
      .map((hit) => `${tool.slug}: ${hit}`),
  );
}

describe("a page that says tick names a checkbox that exists", () => {
  it("health check: the checkbox labels are discovered from every component, wrappers included", () => {
    expect(CHECKBOXES.length).toBeGreaterThanOrEqual(7);
    // Ceiling raised 40 → 60 on 2026-11-08 at the w3 worker integration: the
    // composed tree has 44, every one a real checkbox (members printed and
    // read, not counted). Each lane added its own — Combine tables into one
    // sheet, One sheet per page, Excel's sheet layout pair, Webpage to PDF's
    // capture group, the OCR-first switches — and each stayed under 40 alone.
    // The bound still catches a discovery bug that multiplies the set.
    // Raised 60 -> 100 on 2026-12-05 when audit wave 4 lane w3 (#420) met
    // main: 60 members, printed and read, every one a real checkbox (the new
    // ones: Create Forms' edit-existing-fields panel, Flatten only pages with
    // boxes). A doubled set (120) still fails.
    expect(CHECKBOXES.length).toBeLessThan(100);
    // Every checkbox resolved to at least one name, so none is invisible.
    expect(CHECKBOXES.filter((c) => c.labels.length === 0)).toEqual([]);
    // Positive controls: a plain <label>, a nested <span> label, and one
    // reached only through the Toggle wrapper's `label` prop.
    expect(LABELS.has("Add a date field next to each signature")).toBe(true);
    expect(LABELS.has("Redo existing OCR")).toBe(true);
    expect(LABELS.has("Flatten after filling")).toBe(true);
    expect(LABELS.has("Checked by default")).toBe(true);
    // …and one reached only through the list a component maps over
    // (Protect PDF's permissions, `{info.label}` over PDF_PERMISSIONS).
    expect(LABELS.has("Copying text and images")).toBe(true);
    // …and one named by an imported constant.
    expect(LABELS.has("Clean up noisy scans")).toBe(true);
    // The retired label lives on only in a comment, which is not a control.
    expect(LABELS.has("Skip pages that already have text")).toBe(false);
  });

  it("health check: the pages serve tick claims for this to read", () => {
    const claims = tools.flatMap((tool) =>
      servedFields(tool).flatMap(tickClaims),
    );
    expect(claims.length).toBeGreaterThanOrEqual(4);
    // Ceiling raised 60 → 75 on 2026-11-09 for PDF Booklet Maker, whose page
    // names its back-cover box in the intro, a step and an answer: 61 then,
    // each claim a real tick of a real box (the offenders test below reads
    // every one). The bound still catches a reader that multiplies the set.
    // Raised 75 → 100 on 2026-11-29 when the w2r lane (#408) met main: 77
    // claims, members printed and read, each a real tick of a real box, none
    // read twice from one field (the most repeated, "Recognise text in scans
    // (OCR)", is 4 separate fields on PDF to PowerPoint). The lane added
    // Excel to PDF's Fit all columns on the page width and Put each sheet on
    // one page, PowerPoint to PDF's Combine into one PDF, and Webpage to PDF's
    // Hide common ads and print-styles sentences; it was green on its own base
    // and red only once merged. A reader that doubles the set reads 154.
    // Raised 100 -> 130 on 2026-12-23 for Clean up noisy scans: 100 claims,
    // the two new ones on OCR PDF, both real. A doubled set (200) still fails.
    expect(claims.length).toBeLessThan(130);
  });

  it("the predicate catches the sentences that shipped, and not the fixed ones", () => {
    for (const shipped of [
      "When typed pages and scanned pages sit in the same file, tick Skip pages that already have text so the typed pages are left untouched and only the image pages are recognised.",
      "Under Output, pick Searchable PDF, Text only (a .txt file), or Both. Tick Skip pages that already have text if part of the PDF was typed rather than scanned.",
    ])
      expect(unknownTicks(shipped), shipped).not.toEqual([]);
    for (const fixed of [
      "Tick Redo existing OCR only when an earlier OCR text layer is poor and should be recognised again; text typed into the document is kept either way.",
      "Tick “Flatten after filling”: the values are drawn into the page.",
      'Untick "Add a date field next to each signature" for signature boxes only.',
      // Lowercase after "tick" is a verb phrase, not a control name.
      "Type into text fields, tick checkboxes, pick radio options.",
    ])
      expect(unknownTicks(fixed), fixed).toEqual([]);
  });

  it("no page tells the reader to tick a box that no component renders", () => {
    expect(offenders()).toEqual([]);
  });
});
