import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getToolBySlug } from "@/lib/tools";
import {
  copyFiles,
  flattenForPhraseSearch,
  withoutComments,
} from "@/lib/tools/copy-surface";
import { toolFaq } from "@/lib/tools/tool-facts";

/**
 * No page says that OCR PDF makes a scan's words editable in Edit text.
 *
 * OCR PDF adds an invisible layer, and Edit text refuses it (`describeRun`,
 * proved in `pdf/editor/content-edit.test.ts`). Five places said the
 * opposite when Edit text shipped; four were corrected on 2026-11-06 and the
 * fifth, the derived FAQ in `tool-facts.ts`, was served until 2026-12-23
 * beside an answer on the same page that said it right.
 */

/** Sentences the product shipped; each must be caught. */
const SHIPPED = [
  // tool-facts.ts, until 2026-12-23
  "A scanned page has no text to change until OCR PDF has been run, and text nested inside embedded objects is refused.",
  // content/edit-pdf.ts, until 2026-11-06
  "A scanned page is a picture of words, so it has nothing to edit until OCR PDF has been run on it;",
  // guides/catalog.ts, until 2026-11-06
  "A scanned page has no text to edit until OCR PDF has been run.",
  // edit-runner.tsx, until 2026-11-06
  "A scanned page has no text to edit — run OCR PDF first",
  // wysiwyg-editor.tsx, until 2026-11-06
  "has no text to edit: run OCR PDF on it first.",
  "No editable text on this page. If it is a scan, run OCR PDF on it",
];

/** Each must catch a shipped sentence. */
const CLAIMS = [
  /\bto (?:edit|change) until OCR PDF\b/i,
  /\b(?:text to edit|no editable text)\b[^?]{0,60}\brun OCR PDF\b/i,
];

/** A source's words as a reader gets them, the tool's name put back. */
const words = (source: string) =>
  flattenForPhraseSearch(withoutComments(source))
    .replace(/\$\{\w+\("ocr-pdf"\)\}/g, "OCR PDF")
    .replace(/<ToolLink slug="ocr-pdf" \/>/g, "OCR PDF")
    .replace(/\{" "\}/g, " ")
    .replace(/\s+/g, " ");

describe("the invisible OCR layer is not called editable", () => {
  it("every shipped sentence is caught, and every pattern catches one", () => {
    for (const s of SHIPPED)
      expect(
        CLAIMS.some((c) => c.test(s)),
        s,
      ).toBe(true);
    for (const c of CLAIMS)
      expect(
        SHIPPED.some((s) => c.test(s)),
        String(c),
      ).toBe(true);
  });

  it("no copy a visitor can read says it", () => {
    const files = copyFiles();
    const read = files.map((f) => ({
      f,
      text: words(readFileSync(f, "utf8")),
    }));
    // The places that shipped it are among the files read.
    for (const name of [
      "tool-facts.ts",
      "content/edit-pdf.ts",
      "guides/catalog.ts",
      "edit-runner.tsx",
      "wysiwyg-editor.tsx",
    ])
      expect(
        read.some(
          (r) => r.f.split("\\").join("/").endsWith(name) && /OCR/.test(r.text),
        ),
        name,
      ).toBe(true);
    const said = read.flatMap(({ f, text }) =>
      CLAIMS.flatMap((c) => {
        const at = c.exec(text);
        return at ? [`${f}: ${at[0]}`] : [];
      }),
    );
    expect(said).toEqual([]);
  });

  it("Edit PDF's derived answer says the layer is not offered", () => {
    const answer = toolFaq(getToolBySlug("edit-pdf")!).find((f) =>
      /change the text already/.test(f.question),
    )!.answer;
    expect(answer).toMatch(/OCR PDF adds is not offered/);
  });
});
