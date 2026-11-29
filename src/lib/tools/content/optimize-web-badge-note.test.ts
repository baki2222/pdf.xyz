// @vitest-environment node
/**
 * Every worker tool's content file names its panel's status badge, in the
 * docblock (the notes each claim was read from) and sometimes in a step a
 * reader follows, quoting the badge's words or (in five steps on 2026-11-29)
 * printing them bare after "badge reads". A comment is not a guard, so this
 * test reads the words each badge can actually show and holds every badge
 * label, quoted or not, to them.
 *
 * The subjects are DERIVED, not named: the worker panels come from the
 * registry the tool page indexes (`panelDispatchArms`, which reads the page
 * and follows each route to the module defining the panel), and each slug's
 * content file is `content/<slug>.ts` (FATAL when missing). A panel's ready
 * label is its own `readyLabel="…"` when it passes one, else the shell's
 * default; the other labels are the shell's `badgeFor`.
 *
 * History (audit optimize-web#7, 2026-11-29): the Optimize for Web docblock
 * said the badge "reads \"Secure worker\" in production and \"Local-dev
 * worker\" locally", two labels the shell had stopped drawing ("Secure
 * server" and "Local-dev server"). The first version of this test named its
 * three files (shell, the one panel, optimize-web.ts) and assumed which
 * panel Optimize for Web renders. Its review found the same stale label in
 * seven more content files and in the shell's own docblock, the file the
 * labels were read from, and a matcher that cut each clause at "(" and so
 * could not see `badge ("Secure worker" when ready)`. Widened to every
 * worker tool and the shell, and the parser reads the quotes AFTER the word
 * badge to the end of the clause.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { panelDispatchArms } from "@/tests/worker-panel-dispatch";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const SHELL = "src/components/tools/worker-panel-shell.tsx";
const contentFile = (slug: string) => `src/lib/tools/content/${slug}.ts`;

/** Every label `badgeFor` can return, and the default ready label. */
function shellBadgeLabels(source: string): {
  others: Set<string>;
  ready: string;
} {
  const fn = source.match(/function badgeFor\([\s\S]*?\n\}/);
  if (!fn) throw new Error(`${SHELL}: badgeFor not found`);
  const labels = [...fn[0].matchAll(/label: "([^"]+)"/g)].map((m) => m[1]!);
  const ready = source.match(/readyLabel = "([^"]+)"/);
  if (!ready) throw new Error(`${SHELL}: readyLabel default not found`);
  return { others: new Set(labels), ready: ready[1]! };
}

/** The ready label a panel passes the shell, or null for the default. */
function panelReadyLabel(source: string): string | null {
  const all = [...source.matchAll(/readyLabel="([^"]+)"/g)].map((m) => m[1]!);
  if (all.length > 1) throw new Error("a panel passes two ready labels");
  if (/readyLabel=\{/.test(source))
    throw new Error("a panel passes a computed ready label: read it by hand");
  return all[0] ?? null;
}

/** The most text between "badge" and its first quote, or between quotes. */
const MAX_GAP = 24;
/** A label starts with a capital and holds no code punctuation or comma. */
const LABEL = /^[A-Z][^,{}:[\]]{0,39}$/;

/** What may stand between "badge" and the first quote after it. */
const LEAD_IN =
  /^(?:'s words)?,?\s*(?:which\s+)?(?:\(|(?:then )?reads?\b|to read\b|says?\b|shows?\b)/i;
/** What may stand between two quotes of one list, or a quote and "badge" before it. */
const CONNECTOR = /^\s*(?:[/,]|or|and)?\s*(?:status\s*)?$/i;

/**
 * The quoted words a text attributes to "the badge": comment prefixes are
 * stripped and whitespace collapsed, the text is cut into clauses at `;`,
 * sentence ends and each content field (`title:`, `body:`), and around each
 * word "badge" two chains of quotes are read:
 *
 *  - after it, from a lead-in ("reads", "says", "to read", "("): `badge
 *    reads "A", "B" or "C"`, `badge ("A" when ready)`;
 *  - before it, joined only by "/", ",", "or", "and": `the "A" / "B" badge`.
 *
 * A chain ends at a gap longer than {@link MAX_GAP} or a quote not shaped
 * like a label (a drop zone's "Add your PDF, or browse"), so `the badge, the
 * "Limit" spec row` is not read as the badge's words. `next to "Heading"`
 * names where the badge sits and is dropped before reading.
 */
export function quotedBadgeLabels(text: string): string[] {
  const flat = text
    .replace(/^\s*\*\s?/gm, " ")
    .replace(/\\"/g, '"')
    .replace(/\s+/g, " ")
    .replace(/\b(?:next to|beside) ["“][^"”]*["”]/gi, "");
  const quote = /["“]([^"”]{0,60})["”]/g;
  const out: string[] = [];
  for (const clause of flat.split(/;|\.\s|\b(?:title|body|q|a):/)) {
    const quotes = [...clause.matchAll(quote)].map((m) => ({
      start: m.index,
      end: m.index + m[0].length,
      text: m[1]!,
    }));
    for (const badge of clause.matchAll(/\bbadge\b/gi)) {
      const before: string[] = [];
      let edge = badge.index;
      for (const q of quotes.filter((q) => q.end <= edge).reverse()) {
        const gap = clause.slice(q.end, edge);
        if (gap.length > MAX_GAP || !CONNECTOR.test(gap) || !LABEL.test(q.text))
          break;
        before.unshift(q.text);
        edge = q.start;
      }
      const after: string[] = [];
      edge = badge.index + badge[0].length;
      for (const q of quotes.filter((q) => q.start >= edge)) {
        const gap = clause.slice(edge, q.start);
        const joined = after.length === 0 ? LEAD_IN.test(gap) : true;
        if (gap.length > MAX_GAP || !joined || !LABEL.test(q.text)) break;
        after.push(q.text);
        edge = q.end;
      }
      out.push(...before, ...after);
    }
  }
  return out;
}

/** A label as a step prints it without quotes: a capitalised word and at most one more. */
const BARE_LABEL = String.raw`[A-Z][\w…-]*(?: [a-z][\w-]*)?`;
const BARE = new RegExp(
  String.raw`\bbadge (?:then )?(?:reads|says|shows) (${BARE_LABEL}(?:,? (?:or|and) ${BARE_LABEL})*)`,
  "g",
);

/**
 * The unquoted words a text attributes to "the badge": `the status badge
 * reads Secure server`, `badge says Not enabled or Status unknown`. Review
 * of this guard (2026-11-29) found the steps readers see name the badge this
 * way in five files, none of which {@link quotedBadgeLabels} reads: a step
 * changed to "reads Secure worker" stayed green. A quote after the verb is
 * left to the quoted reader.
 */
export function unquotedBadgeLabels(text: string): string[] {
  const flat = text.replace(/^\s*\*\s?/gm, " ").replace(/\s+/g, " ");
  return [...flat.matchAll(BARE)].flatMap((m) =>
    m[1]!.split(/,? (?:or|and) /).map((l) => l.trim()),
  );
}

const shell = shellBadgeLabels(read(SHELL));
const arms = panelDispatchArms();
const subjects = arms.flatMap((arm) => {
  const own = panelReadyLabel(read(arm.file));
  const allowed = new Set([...shell.others, own ?? shell.ready]);
  return arm.slugs.map((slug) => ({ slug, panel: arm.file, allowed }));
});

describe("worker tools name the badge their panel really shows", () => {
  it("health: the shell's label set is read and is the size it should be", () => {
    expect([...shell.others].sort()).toEqual(
      ["Checking…", "Local-dev server", "Not enabled", "Status unknown"].sort(),
    );
    expect(shell.ready).toBe("Secure server");
  });

  it("health: the worker tools are derived from the page's registry, and each has a content file", () => {
    // 13 panels serving 22 tools on 2026-11-29; a collapse of the read
    // would make every check below vacuous.
    expect(arms.length).toBeGreaterThanOrEqual(12);
    expect(subjects.length).toBeGreaterThanOrEqual(20);
    expect(subjects.map((s) => s.slug)).toEqual(
      expect.arrayContaining(["optimize-web", "ocr-pdf", "pdf-to-word"]),
    );
    for (const s of subjects)
      expect(() => read(contentFile(s.slug))).not.toThrow();
    // OCR passes its own ready label; Optimize for Web uses the default.
    const ocr = subjects.find((s) => s.slug === "ocr-pdf")!;
    expect(ocr.allowed.has("Available")).toBe(true);
    expect(ocr.allowed.has("Secure server")).toBe(false);
    const ow = subjects.find((s) => s.slug === "optimize-web")!;
    expect(ow.allowed.has("Secure server")).toBe(true);
  });

  it("positive controls: each stale shape the review found is caught", () => {
    const shapes: [string, string[]][] = [
      [
        ' * the badge then\n *    reads "Secure worker" in production and "Local-dev worker" locally, so',
        ["Secure worker", "Local-dev worker"],
      ],
      [
        ' *  - panel.tsx — status badge\n *    ("Secure worker" when ready), no uploader at all when the worker is not\n *    ready, one PDF via a drop zone titled "Add a PDF, or" + browse.',
        ["Secure worker"],
      ],
      [
        ' * the "Add your PDF, or browse" drop zone with the "Selectable PDF" hint, the badge\n *    reads "Checking…", "Status unknown" or "Secure worker".',
        ["Checking…", "Status unknown", "Secure worker"],
      ],
      [
        ' * "Your PDF is ready.", the "Secure\n *    worker" / "Not enabled" / "Status unknown" badge, the "Limit" spec row,',
        ["Secure worker", "Not enabled", "Status unknown"],
      ],
      [
        'Convert to PDF works only when the status badge next to "Office conversion" says "Secure server"; any other badge comes with a note that says "Conversion is unavailable right now."',
        ["Secure server"],
      ],
      [
        ' * The badge reads "Secure\n *    worker" in production.',
        ["Secure worker"],
      ],
      [
        "shows the answer in a badge, which reads “Secure worker” on the live site.",
        ["Secure worker"],
      ],
    ];
    for (const [text, want] of shapes)
      expect(quotedBadgeLabels(text)).toEqual(want);
  });

  it("every badge label a worker tool's content file quotes is one its panel draws", () => {
    const stale: string[] = [];
    const per = new Map<string, number>();
    for (const s of subjects) {
      const found = quotedBadgeLabels(read(contentFile(s.slug)));
      per.set(s.slug, found.length);
      for (const l of found)
        if (!s.allowed.has(l)) stale.push(`${s.slug}: "${l}"`);
    }
    // A corpus that quietly shrinks would pass vacuously. On 2026-11-29 the
    // reader found 26 quotes in 11 files (Optimize for Web: 5, its two notes
    // and its first step); a parser change that loses a shape shows here.
    const quoted = [...per.values()].reduce((a, b) => a + b, 0);
    expect(per.get("optimize-web")).toBe(5);
    expect(quoted).toBeGreaterThanOrEqual(25);
    expect(
      [...per.values()].filter((n) => n > 0).length,
    ).toBeGreaterThanOrEqual(11);
    expect(stale).toEqual([]);
  });

  it("positive controls: the unquoted shapes readers see are read, and quoted ones are left alone", () => {
    const shapes: [string, string[]][] = [
      [
        "it is sent only when you press Export DOCX, which works once the status badge reads Secure worker. Press Remove",
        ["Secure worker"],
      ],
      [
        "works only while the panel's status badge reads Secure server; if it says Not enabled or Status unknown, nothing",
        ["Secure server"],
      ],
      [
        "Unlock PDF, which works once the badge reads Secure server; if no server is available",
        ["Secure server"],
      ],
      [
        "the badge says Not enabled or Status unknown, and",
        ["Not enabled", "Status unknown"],
      ],
      [
        "Extract tables works only while the status badge reads Secure server, and a Remove button",
        ["Secure server"],
      ],
      ['once the badge reads "Secure server", the button works', []],
    ];
    for (const [text, want] of shapes)
      expect(unquotedBadgeLabels(text)).toEqual(want);
  });

  it("every badge label a worker tool's steps name without quotes is one its panel draws", () => {
    const stale: string[] = [];
    const files = new Set<string>();
    for (const s of subjects) {
      const found = unquotedBadgeLabels(read(contentFile(s.slug)));
      if (found.length > 0) files.add(s.slug);
      for (const l of found)
        if (!s.allowed.has(l)) stale.push(`${s.slug}: "${l}"`);
    }
    // The five files the review found on 2026-11-29: the corpus the reader
    // was written from, so a reader that stops seeing them fails here.
    expect([...files]).toEqual(
      expect.arrayContaining([
        "chat-with-pdf",
        "extract-tables",
        "pdf-to-powerpoint",
        "pdf-to-word",
        "unlock-pdf",
      ]),
    );
    expect(stale).toEqual([]);
  });

  it("the shell's own notes quote only labels some panel draws", () => {
    const anyPanel = new Set(subjects.flatMap((s) => [...s.allowed]));
    const found = quotedBadgeLabels(read(SHELL));
    expect(found.length).toBeGreaterThanOrEqual(1);
    expect(found.filter((l) => !anyPanel.has(l))).toEqual([]);
  });
});
