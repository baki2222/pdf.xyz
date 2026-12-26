import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { NEW_FIELD_TYPES } from "@/lib/pdf/create-forms";
import { EDITOR_FIELD_LABEL } from "@/lib/pdf/editor/model";
import { DETECTION_RULES } from "@/lib/pdf/form-detect";
import { toolContent } from "@/lib/tools/content";
import { getRelatedTools, getToolBySlug } from "@/lib/tools";

/**
 * Audit edit-pdf#5. Until 2026-12-26 Edit PDF had no finder: its page said
 * "Edit PDF does not look for the blanks on a form" and sent a visitor with a
 * flat form to Create Fillable Forms (2026-11-29), and this file held that.
 * Edit PDF has Find fields itself now, so what was pinned is INVERTED: the
 * page says so, and names the other tool only for what its own fields lack.
 *
 * Each claim is bound to the thing that makes it true: the button label to
 * the toolbar that renders it, the examples to the detector's own rules, what
 * is lacking to both tools' field lists, the link to what `getRelatedTools`
 * hands the page. The served HTML is read in
 * `e2e/edit-pdf-form-pointer.spec.ts`, and the button pressed in
 * `e2e/edit-pdf-find-fields.spec.ts`.
 */

const editPdf = toolContent["edit-pdf"]!;
const createForms = getToolBySlug("create-forms")!;
const copy = [
  ...editPdf.intro,
  ...editPdf.useCases.map((u) => `${u.title} ${u.body}`),
  ...editPdf.faqs.map((f) => `${f.q} ${f.a}`),
].join(" ");

const flat = editPdf.useCases.find((u) => /flat form/i.test(u.title))!.body;

describe("Edit PDF's page says what its Find fields does for a flat form (audit edit-pdf#5)", () => {
  // INVERTED 2026-12-26: this read the label from Create Fillable Forms'
  // runner, and the page said Edit PDF had no such button.
  it("names the button, which the editor's Forms group renders", () => {
    expect(flat).toContain("Under Forms, press “Find fields”");
    expect(copy).not.toMatch(/does not look for the blanks/);
    const toolbar = readFileSync(
      "src/components/tools/runner/editor/toolbar.tsx",
      "utf8",
    );
    expect(toolbar).toContain('FIND_FIELDS_LABEL = "Find fields"');
    expect(toolbar).toMatch(
      /group\.name === "Forms" && \([^)]*label=\{FIND_FIELDS_LABEL\}/,
    );
  });

  it("sends a visitor to Create Fillable Forms for what the editor's fields lack", () => {
    expect(flat).toContain(
      `For character limits, list fields or sizes typed as numbers, use ${createForms.name}.`,
    );
    expect(NEW_FIELD_TYPES).toContain("optionlist");
    expect(Object.keys(EDITOR_FIELD_LABEL)).not.toContain("optionlist");
    const model = readFileSync("src/lib/pdf/editor/model.ts", "utf8");
    expect(model).not.toContain("maxLength");
  });

  it("says a signature line becomes a signature field, and that it can be wrong", () => {
    expect(flat).toMatch(
      /labelled Signature is suggested as a signature field/,
    );
    expect(flat).toMatch(/can miss a blank or suggest a wrong one/);
  });

  it("each example of a blank is one the detector really looks for", () => {
    // CHANGED 2026-11-29 (review finding 6): the list now ends its own
    // sentence; it used to run on into ", and suggests".
    const examples = /blanks such as ([^.]+?)[.]/.exec(copy)?.[1];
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

  // Review finding 6 (2026-11-29): the use case said "suggested fields to
  // check and add" and then "suggests fields for you to check and add" in
  // the next sentence.
  it("says what Find fields does once, not twice", () => {
    expect(flat.match(/“Find fields”/g)).toHaveLength(1);
    expect(flat.match(/fields suggested/g)).toHaveLength(1);
  });

  it("says a page that is only a picture is not searched", () => {
    expect(flat).toMatch(/only a picture is not searched/);
  });

  it("the page renders a link to Create Fillable Forms in its Related tools", () => {
    expect(
      getRelatedTools(getToolBySlug("edit-pdf")!, 3).map((t) => t.slug),
    ).toContain("create-forms");
  });
});
