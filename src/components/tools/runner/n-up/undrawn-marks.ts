/**
 * What the sheets and the booklet say of comments the PDF only describes
 * (finding organize-5, 2026-12-28). A highlight can be stored as a place and
 * a colour, with its drawing left to the reader; a sheet takes drawings only,
 * so it is left off, and named here by kind and number.
 */
const KIND: Record<string, readonly [one: string, many: string]> = {
  Highlight: ["highlight", "highlights"],
  Underline: ["underline", "underlines"],
  Squiggly: ["wavy underline", "wavy underlines"],
  StrikeOut: ["strikethrough", "strikethroughs"],
  FreeText: ["text box", "text boxes"],
  Text: ["note", "notes"],
  Ink: ["freehand line", "freehand lines"],
  Line: ["line", "lines"],
  PolyLine: ["line", "lines"],
  Square: ["rectangle", "rectangles"],
  Circle: ["ellipse", "ellipses"],
  Polygon: ["polygon", "polygons"],
};
const OTHER = ["other comment", "other comments"] as const;

/** `fields` are the names of the form fields whose answer was left off. */
export function undrawnFieldsNote(
  fields: readonly string[],
  where: "on the sheets" | "in the booklet",
): string | null {
  if (fields.length === 0) return null;
  return `Not ${where}: the value of ${fields.join(", ")}. The file holds no drawing of it and it could not be drawn here, so keep the original to show it.`;
}

/** `marks` are the annotations' kinds as the PDF names them, one each. */
export function undrawnMarksNote(
  marks: readonly string[],
  where: "on the sheets" | "in the booklet",
): string | null {
  if (marks.length === 0) return null;
  const counts = new Map<readonly [string, string], number>();
  for (const mark of marks) {
    const kind = Object.hasOwn(KIND, mark) ? KIND[mark]! : OTHER;
    counts.set(kind, (counts.get(kind) ?? 0) + 1);
  }
  const parts = [...counts].map(([[one, many], n]) =>
    n === 1 ? `1 ${one}` : `${n} ${many}`,
  );
  const last = parts.pop()!;
  const list = parts.length > 0 ? `${parts.join(", ")} and ${last}` : last;
  const them = marks.length === 1 ? "it" : "them";
  return `Not ${where}: ${list}. The file holds no drawing of ${them}, so keep the original to show ${them}.`;
}
