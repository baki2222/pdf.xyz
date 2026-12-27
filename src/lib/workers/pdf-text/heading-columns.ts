/**
 * A heading set in the middle of a wide column can stand clear of every value
 * under it: browsers print a table so when nobody sets its headings' side. No
 * box covers both, so the white space between them reads as a gutter, and one
 * printed column becomes two: one with the heading alone, one with the values.
 *
 * Where such halves stand in a row, one of each in turn, and none is left over,
 * there is one way to pair them, and that is taken. An odd one out says that a
 * column may lack its heading or its values, and nothing is joined.
 *
 * Used for pages that read from the right (2026-12-27). A page that reads from
 * the left has its own narrower rule (`joinComplementaryColumns`), which joins
 * a heading to the values after it and never to those before.
 */
export function headingPairs(
  /** Which cells hold text, the heading row first. */
  filled: readonly (readonly boolean[])[],
): number[] {
  const count = filled[0]?.length ?? 0;
  /** A heading alone, values alone, or neither. */
  const half = Array.from({ length: count }, (_, c) => {
    const heading = filled[0]![c] === true;
    const values = filled.slice(1).some((row) => row[c] === true);
    return heading === values ? "" : heading ? "heading" : "values";
  });
  const to: number[] = [];
  let next = 0;
  for (let c = 0; c < count;) {
    let end = c;
    while (
      half[c] !== "" &&
      end + 1 < count &&
      half[end + 1] !== "" &&
      half[end + 1] !== half[end]
    )
      end += 1;
    const length = end - c + 1;
    const paired = half[c] !== "" && length % 2 === 0;
    for (let i = 0; i < length; i++)
      to.push(next + (paired ? Math.floor(i / 2) : i));
    next += paired ? length / 2 : length;
    c = end + 1;
  }
  return to;
}
