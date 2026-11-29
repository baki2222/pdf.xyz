/**
 * The Optimize for Web content file names the panel's status badge in two
 * places: its docblock (the notes every claim was read from) and the first
 * step a reader follows. Both quote the badge's words. A comment is not a
 * guard, so this test reads the words the badge can actually show from the
 * shell that draws it and holds every quoted badge label in the content file
 * to that set.
 *
 * History (audit optimize-web#7, 2026-11-29): the docblock said the badge
 * "reads \"Secure worker\" in production and \"Local-dev worker\" locally",
 * two labels the shell had stopped drawing ("Secure server" and "Local-dev
 * server"). Nothing reader-facing was wrong, but the note the copy was
 * checked against was. This test was red on that line first.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

const SHELL = "src/components/tools/worker-panel-shell.tsx";
const PANEL = "src/components/tools/pdf-structure-worker-panel.tsx";
const CONTENT = "src/lib/tools/content/optimize-web.ts";

/** Every label `badgeFor` can return, plus the default ready label. */
function shellBadgeLabels(source: string): Set<string> {
  const fn = source.match(/function badgeFor\([\s\S]*?\n\}/);
  if (!fn) throw new Error(`${SHELL}: badgeFor not found`);
  const labels = [...fn[0].matchAll(/label: "([^"]+)"/g)].map((m) => m[1]!);
  const ready = source.match(/readyLabel = "([^"]+)"/);
  if (!ready) throw new Error(`${SHELL}: readyLabel default not found`);
  return new Set([...labels, ready[1]!]);
}

/**
 * The quoted words a text attributes to "the badge": comment prefixes are
 * stripped and whitespace collapsed, the text is cut into clauses at `;`,
 * `(`, sentence ends and each content field (`title:`, `body:`), and every quoted string in a clause that names a
 * badge is a claim about the badge's words.
 */
export function quotedBadgeLabels(text: string): string[] {
  const flat = text
    .replace(/^\s*\*\s?/gm, " ")
    .replace(/\\"/g, '"')
    .replace(/\s+/g, " ");
  return flat
    .split(/;|\(|\.\s|\b(?:title|body|q|a):/)
    .filter((clause) => /\bbadge\b/i.test(clause))
    .flatMap((clause) =>
      // A label starts with a capital and holds no code punctuation, so the
      // gap between two string literals in the source is not read as one.
      [...clause.matchAll(/["“]([A-Z][^"”,{}:[\]]{0,39})["”]/g)].map(
        (m) => m[1]!,
      ),
    );
}

describe("Optimize for Web names the badge the panel really shows", () => {
  const labels = shellBadgeLabels(read(SHELL));

  it("health: the shell's label set is read and is the size it should be", () => {
    // Checking…, Status unknown, Not enabled, Local-dev server, the default.
    expect([...labels].sort()).toEqual(
      [
        "Checking…",
        "Local-dev server",
        "Not enabled",
        "Secure server",
        "Status unknown",
      ].sort(),
    );
  });

  it("the panel uses the shell's default ready label", () => {
    const panel = read(PANEL);
    expect(panel).toContain("<WorkerPanelShell");
    expect(panel).not.toMatch(/readyLabel=/);
  });

  it("positive control: a stale label in a badge clause is caught", () => {
    const stale =
      ' * the badge then\n *    reads "Secure worker" in production and "Local-dev worker" locally, so';
    const found = quotedBadgeLabels(stale);
    expect(found).toEqual(["Secure worker", "Local-dev worker"]);
    expect(found.filter((l) => !labels.has(l))).toHaveLength(2);
  });

  it("every badge label the content file quotes is one the shell draws", () => {
    const quoted = quotedBadgeLabels(read(CONTENT));
    // The docblock's top note (2), its drop-box note (2) and the first step
    // (1): a corpus that quietly shrinks would pass vacuously.
    expect(quoted.length).toBeGreaterThanOrEqual(5);
    expect(quoted.filter((l) => !labels.has(l))).toEqual([]);
  });
});
