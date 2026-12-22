/**
 * What a spreadsheet SHOWS for a stored date: the serial, displayed through
 * the cell's number format. For tests that hold a date cell to the print.
 *
 * Written from Excel's format codes and sharing nothing with the writer
 * (`workers/ooxml/sheet-cells.ts`), so a wrong format cannot be agreed with
 * by its own inverse. It knows only the codes a plain date needs and THROWS
 * on anything else, so an unexpected format is an error, not a blank.
 *
 * An unescaped `/` throws on purpose: Excel replaces it with the date
 * separator of the reader's Windows region (`05.Jan.2026` in Germany), so
 * only an escaped one is sure to show as printed.
 */
const MONTHS = [
  ["Jan", "January"],
  ["Feb", "February"],
  ["Mar", "March"],
  ["Apr", "April"],
  ["May", "May"],
  ["Jun", "June"],
  ["Jul", "July"],
  ["Aug", "August"],
  ["Sep", "September"],
  ["Oct", "October"],
  ["Nov", "November"],
  ["Dec", "December"],
] as const;

/** The day a serial stands for (1900 system, from 1 March 1900 on). */
export function serialDay(serial: string): {
  year: number;
  month: number;
  day: number;
} {
  if (!/^\d+$/.test(serial)) throw new Error(`not a whole serial: ${serial}`);
  const date = new Date(Date.UTC(1899, 11, 30 + Number(serial)));
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  };
}

export function shownDate(serial: string, format: string): string {
  const { year, month, day } = serialDay(serial);
  const two = (n: number) => String(n).padStart(2, "0");
  const codes: Record<string, string> = {
    d: String(day),
    dd: two(day),
    m: String(month),
    mm: two(month),
    mmm: MONTHS[month - 1]![0],
    mmmm: MONTHS[month - 1]![1],
    yyyy: String(year),
  };
  return format.replace(
    /\\(.)|([a-z])\2*|[^a-z]/g,
    (piece, escaped: string | undefined, letter: string | undefined) => {
      if (escaped) return escaped;
      if (letter && codes[piece] !== undefined) return codes[piece];
      if (/^[ ,-]$/.test(piece)) return piece;
      throw new Error(`"${piece}" in the format "${format}" is not known here`);
    },
  );
}
