import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DETECTION_RULES } from "@/lib/pdf/form-detect";
import { toolContent } from "@/lib/tools/content";
import { getRelatedTools, getToolBySlug } from "@/lib/tools";

/**
 * Audit edit-pdf#5 (2026-11-06, re-measured 2026-11-29): Edit PDF could only
 * have fields dragged out one at a time, and never said that Create Fillable
 * Forms finds the blanks on a flat form for you. Now its page says so, links
 * the tool (a Related tools card, which the page renders as a link), and says
 * plainly that a scanned form is not searched.
 *
 * Each claim is bound to the thing that makes it true: the button label to
 * the runner that renders it, the examples to the detector's own rules, the
 * link to what `getRelatedTools` hands the page. The served HTML is read in
 * `e2e/edit-pdf-form-pointer.spec.ts`.
 */

const editPdf = toolContent["edit-pdf"]!;
const createForms = getToolBySlug("create-forms")!;
const copy = [
  ...editPdf.intro,
  ...editPdf.useCases.map((u) => `${u.title} ${u.body}`),
  ...editPdf.faqs.map((f) => `${f.q} ${f.a}`),
].join(" ");

describe("Edit PDF points flat forms to Create Fillable Forms' Find fields (audit edit-pdf#5)", () => {
  it("names the tool and its button, and the button is the one that runner renders", () => {
    expect(copy).toContain(createForms.name);
    expect(copy).toContain("“Find fields”");
    const runner = readFileSync(
      "src/components/tools/runner/create-forms-runner.tsx",
      "utf8",
    );
    expect(runner).toMatch(/>\s*Find fields\s*</);
  });

  it("each example of a blank is one the detector really looks for", () => {
    const examples = /such as ([^.]+?), and suggests/.exec(copy)?.[1];
    expect(examples, "no example list in the pointer").toBeTruthy();
    const named = examples!.split(/,\s*|\s+and\s+/).map((s) => s.trim());
    const rule: Record<string, string> = {
      underscores: "underscore-run",
      "empty boxes": "square-checkbox",
      "empty table cells": "table-cell",
    };
    expect(named.sort()).toEqual(Object.keys(rule).sort());
    const ids = DETECTION_RULES.map((r) => r.id as string);
    for (const id of Object.values(rule)) expect(ids).toContain(id);
  });

  it("says a scanned form is not searched", () => {
    expect(copy).toMatch(/scanned form[^.]*is not searched/);
  });

  it("the page renders a link to Create Fillable Forms in its Related tools", () => {
    expect(
      getRelatedTools(getToolBySlug("edit-pdf")!, 3).map((t) => t.slug),
    ).toContain("create-forms");
  });
});
