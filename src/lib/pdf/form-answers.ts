/**
 * The answers of a filled form. They belong to the form and not to the page,
 * so no tool that reads a page's text has them: PDF to Text, Markdown, HTML
 * and EPUB each count them here, and say how many they left out.
 */

/** What pdf.js's `getAnnotations()` gives for a form field, as read here. */
interface FieldLike {
  subtype?: unknown;
  fieldName?: unknown;
  fieldValue?: unknown;
}

/** Counts a document's answered fields: one on two pages is one answer. */
export function answeredFields() {
  const answered = new Set<unknown>();
  return {
    add(annotations: readonly unknown[]): void {
      for (const annotation of annotations as readonly FieldLike[]) {
        const { subtype, fieldName, fieldValue } = annotation;
        // An unticked box's value is "Off"; a list's is an array.
        if (
          subtype === "Widget" &&
          fieldValue &&
          !["", "Off"].includes(String(fieldValue).trim())
        )
          answered.add(fieldName);
      }
    },
    get count(): number {
      return answered.size;
    },
  };
}

/** Says so; `madeFile` is false where the page gave no text for a file. */
export function formAnswersNote(n: number, madeFile = true): string | null {
  if (n <= 0) return null;
  const [answers, are] = n === 1 ? ["answer", "is"] : ["answers", "are"];
  const where = madeFile ? "in the file" : "part of the page";
  return `${n.toLocaleString("en-US")} ${answers} filled in on this form ${are} not ${where}. Flatten PDF makes typed answers part of the page. Convert the PDF it gives you, and look where they land: they can end up away from their question.`;
}
