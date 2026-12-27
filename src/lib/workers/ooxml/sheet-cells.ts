/**
 * SpreadsheetML cells, written ONE way for every XLSX this worker produces.
 *
 * Two engines write workbooks — PDF to Excel (`../pdf-office-export`) and
 * Extract Tables (`../table-extract`). They used to carry a cell writer each,
 * and the copies disagreed: Extract Tables wrote base-26 column letters
 * (A…Z, AA…), PDF to Excel clamped every column past Z onto `Z`, so a wide
 * row came out as `Z1 Z1 Z1` — duplicate refs, which Excel "repairs" by
 * dropping cells. Both also stored every cell as text, so `SUM` over a
 * converted invoice returned 0. One module now owns the reference, the cell
 * and the number rules, and both engines import it.
 */

import { startsAtRight } from "../pdf-office-export/docx-direction";

export const SHEET_MAIN_NS =
  "http://schemas.openxmlformats.org/spreadsheetml/2006/main";

/** A1-style column letters for a 0-based column index: 0 → A, 25 → Z, 26 → AA. */
export function columnRef(index: number): string {
  if (!Number.isInteger(index) || index < 0)
    throw new RangeError(`column index must be a non-negative integer`);
  let ref = "";
  let n = index;
  do {
    ref = String.fromCharCode(65 + (n % 26)) + ref;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return ref;
}

/**
 * Characters XML 1.0 cannot carry at all, escaped or not. One of them in a
 * cell makes Excel refuse the whole workbook, and extracted PDF text does
 * contain stray control characters.
 */
const XML_INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g;

export function xmlEscape(value: string): string {
  return value
    .replace(XML_INVALID, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** A cell's text read as a number: the value Excel stores, and how to show it. */
export interface SheetNumber {
  /** The `<v>` content: plain decimal digits, no grouping, no symbol. */
  value: string;
  /** The number format that shows `value` the way the source text did. */
  format: string;
}

const CURRENCY = "$£€¥₹৳";
/** Thousands grouping (1,250) or, consistently, Indian lakh grouping (1,25,000). */
const THOUSANDS = "\\d{1,3}(?:,\\d{3})+";
const LAKH = "\\d{1,2}(?:,\\d{2})+,\\d{3}";
const NUMBER = new RegExp(
  `^([-−])?([${CURRENCY}])?([-−])?(${THOUSANDS}|${LAKH}|\\d+)(?:\\.(\\d+))?(%)?$`,
  "u",
);
const IS_THOUSANDS = new RegExp(`^${THOUSANDS}$`);
const IS_LAKH = new RegExp(`^${LAKH}$`);
/** Excel keeps 15 significant digits; a longer number is an ID, not a value. */
export const MAX_SIGNIFICANT_DIGITS = 15;

/** Move the decimal point two places left, exactly (no floating point). */
function percentValue(int: string, frac: string): string {
  const digits = int + frac;
  const point = int.length - 2;
  const shifted =
    point <= 0
      ? `0.${"0".repeat(-point)}${digits}`
      : `${digits.slice(0, point)}.${digits.slice(point)}`;
  return shifted
    .replace(/^0+(?=\d)/, "")
    .replace(/(\.\d*?)0+$/, "$1")
    .replace(/\.$/, "");
}

/** One signed amount, before any accounting wrapper is applied. */
interface Amount {
  negative: boolean;
  /** Unsigned `<v>` digits. */
  value: string;
  /** The format for the amount shown as a positive number. */
  positive: string;
  /** Grouped, a fraction or a currency symbol: plainly an amount, not a mark. */
  amountShaped: boolean;
  percent: boolean;
  lakh: boolean;
}

function amountOf(text: string): Amount | null {
  const m = NUMBER.exec(text);
  if (!m) return null;
  const [, sign1, currency, sign2, grouped, fraction = "", percent] = m;
  if (sign1 && sign2) return null;
  if (currency && percent) return null;
  const int = grouped!.replace(/,/g, "");
  if (int.length > 1 && int.startsWith("0")) return null;
  if ((int + fraction).replace(/^0+/, "").length > MAX_SIGNIFICANT_DIGITS)
    return null;
  const value = percent
    ? percentValue(int, fraction)
    : fraction
      ? `${int}.${fraction}`
      : int;
  const symbol = currency ? `"${currency}"` : "";
  const decimals = fraction ? `.${"0".repeat(fraction.length)}` : "";
  return {
    negative: !!(sign1 || sign2),
    value,
    positive:
      symbol +
      (grouped!.includes(",") ? "#,##0" : "0") +
      decimals +
      (percent ? "%" : ""),
    amountShaped: grouped!.includes(",") || !!fraction || !!currency,
    percent: !!percent,
    lakh: IS_LAKH.test(grouped!) && !IS_THOUSANDS.test(grouped!),
  };
}

/**
 * Indian lakh/crore grouping (1,25,000 and 1,00,00,000) as a display format.
 * Excel has no locale-free code for it, so this is the usual conditional
 * one: crore from 1,00,00,000, lakh from 1,00,000, thousands below. Past
 * 99 crore the leftmost group grows instead of splitting — a display limit,
 * never a value one.
 */
function lakhFormat(symbol: string, decimals: string): string {
  return `[>=10000000]${symbol}##\\,##\\,##\\,##0${decimals};[>=100000]${symbol}##\\,##\\,##0${decimals};${symbol}##,##0${decimals}`;
}

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
/** Full, three-letter, or `Sept`; read in any letter case. */
const MONTH = `${MONTHS.join("|")}|${MONTHS.map((m) => m.slice(0, 3)).join("|")}|Sept`;
/** 05-Jan-2026, 5 January 2026, 05/Jan/2026: the same separator twice. */
const DAY_FIRST = new RegExp(`^(\\d{1,2})([ /-])(${MONTH})\\2(\\d{4})$`, "i");
/** Jan 05, 2026 and January 5 2026. */
const MONTH_FIRST = new RegExp(`^(${MONTH}) (\\d{1,2})(,?) (\\d{4})$`, "i");
/** 2026-01-05 and 2026/01/05. */
const YEAR_FIRST = /^(\d{4})([-/])(\d{2})\2(\d{2})$/;
/** Excel's day 0 in its 1900 date system (it counts a 29 Feb 1900 that never was). */
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
/** Before this day Excel's phantom 29 Feb 1900 shifts every serial by one. */
const FIRST_SAFE_DAY = Date.UTC(1900, 2, 1);

/** A separator as format code: Excel turns a bare `/` into its region's own. */
const literal = (separator: string) => separator.replace("/", "\\/");
const dayCode = (day: string) => (day.startsWith("0") ? "dd" : "d");
/** `May` is both its names; the format shows the same either way. */
const monthCode = (name: string) =>
  name.length === 3 || /^sept$/i.test(name) ? "mmm" : "mmmm";

/**
 * A date only when it is spelled one of these ways, and exists:
 *  - year first, in figures: `2026-01-05`, `2026/01/05`;
 *  - day, English month name, four-digit year, with the same single space,
 *    hyphen or slash twice: `05-Jan-2026`, `5 January 2026`, `05/Jan/2026`;
 *  - month name first: `Jan 05, 2026`, `January 5 2026`.
 *
 * The month name is full, three letters or `Sept`, in any letter case. The
 * format shows the date as printed, except that Excel has no code for
 * capitals or for `Sept`: `05 JAN 2026` shows as `05 Jan 2026`, and
 * `5 Sept 2026` as `5 Sep 2026`. An Excel in another language writes the
 * month in that language (`5-Mrz-2026` in German).
 *
 * A no-break space or a typographic hyphen is read as the plain one it
 * looks like; a dash is not a hyphen, and stays text.
 *
 * `05/01/2026` is the 5th of January in one country and the 1st of May in
 * another, so it stays text, as do two-digit years, mixed separators, dots,
 * ordinals and month names in other languages. Until 2026-12-23 only ISO and
 * title-case names between single spaces were dates, so the usual spellings
 * of a bank statement stayed text while the pages said they did not.
 */
function parseSheetDate(printed: string): SheetNumber | null {
  const text = printed
    .replace(/[\u00A0\u202F]/g, " ")
    .replace(/[\u2010\u2011]/g, "-");
  let year: string, name: string, day: string, format: string;
  let month: number;
  let m: RegExpExecArray | null;
  if ((m = YEAR_FIRST.exec(text))) {
    const sep = literal(m[2]!);
    [year, month, day] = [m[1]!, Number(m[3]), m[4]!];
    format = `yyyy${sep}mm${sep}dd`;
  } else {
    if ((m = DAY_FIRST.exec(text))) {
      const sep = literal(m[2]!);
      [day, name, year] = [m[1]!, m[3]!, m[4]!];
      format = `${dayCode(day)}${sep}${monthCode(name)}${sep}yyyy`;
    } else if ((m = MONTH_FIRST.exec(text))) {
      [name, day, year] = [m[1]!, m[2]!, m[4]!];
      format = `${monthCode(name)} ${dayCode(day)}${m[3]} yyyy`;
    } else return null;
    const start = name.slice(0, 3).toLowerCase();
    month = MONTHS.findIndex((f) => f.toLowerCase().startsWith(start)) + 1;
  }
  return dateCell(Number(year), month, Number(day), format);
}

/** The serial of a day that exists and that Excel counts correctly. */
export function dateCell(
  year: number,
  month: number,
  day: number,
  format: string,
): SheetNumber | null {
  const time = Date.UTC(year, month - 1, day);
  const back = new Date(time);
  if (
    back.getUTCFullYear() !== year ||
    back.getUTCMonth() !== month - 1 ||
    back.getUTCDate() !== day ||
    time < FIRST_SAFE_DAY
  )
    return null;
  return { value: String((time - EXCEL_EPOCH) / 86_400_000), format };
}

/**
 * The number a cell's WHOLE text denotes, or `null` when it is not
 * unambiguously one — in which case the cell stays text, exactly as printed.
 *
 * Deliberately narrow, because Excel's own guessing is what users fear:
 *  - grouping in the thousands shape `1,250.00` or, consistently, the lakh
 *    shape `1,25,000.00` (since 2026-11-08, audit pdf-to-excel#4: ₹ and ৳
 *    were accepted while the way amounts in them are printed was not); a
 *    mixed `1,234,56,789`, `1,25` and the European `1.250,00` stay text —
 *    no locale is guessed;
 *  - an accounting negative, `(1,250.00)` or `1,250.00-`, is negative — but
 *    only around something plainly an amount (grouped, a fraction or a
 *    currency symbol): a bare `(3)` is a note mark and stays text;
 *  - a date that exists and is spelled with the year first or with an
 *    English month name and a four-digit year is a date
 *    ({@link parseSheetDate}); `05/01/2026` and `05-Jan-26` stay text;
 *  - a leading zero (`00123`, `0012`) is an ID or a code and stays text;
 *    `0` and `0.5` are numbers;
 *  - more than 15 significant digits stays text (an account number would
 *    otherwise lose its tail);
 *  - one leading currency symbol OR one trailing `%`, never both; ranges
 *    and anything else stay text;
 *  - Arabic and Persian digits are read by the same rules
 *    ({@link nativeAmount}); a date in them stays text.
 */
export function parseSheetNumber(text: string): SheetNumber | null {
  return parseSheetDate(text) ?? amountCell(text) ?? nativeAmount(text);
}

function amountCell(text: string): SheetNumber | null {
  const bracketed = /^\((.+)\)$/.exec(text);
  const trailing = bracketed ? null : /^(.+)-$/.exec(text);
  const wrapped = bracketed ?? trailing;
  const amount = amountOf(wrapped ? wrapped[1]! : text);
  if (!amount) return null;
  if (wrapped) {
    if (amount.negative || amount.percent || !amount.amountShaped) return null;
    const p = amount.positive;
    return {
      value: `-${amount.value}`,
      format: bracketed ? `${p};(${p})` : `${p};${p}-`,
    };
  }
  const symbol = /^"[^"]+"/.exec(amount.positive)?.[0] ?? "";
  const decimals = /\.0+$/.exec(amount.positive)?.[0] ?? "";
  return {
    value: `${amount.negative ? "-" : ""}${amount.value}`,
    format:
      amount.lakh && !amount.negative
        ? lakhFormat(symbol, decimals)
        : amount.positive,
  };
}

/** Arabic and Persian digits: their zero, and the code that shows them. */
const NATIVE_DIGITS = [
  { digit: /[\u0660-\u0669]/g, zero: 0x0660, shown: "[$-2000000]" },
  { digit: /[\u06F0-\u06F9]/g, zero: 0x06f0, shown: "[$-3000000]" },
];
/** The Arabic decimal and thousands separators and percent sign. */
const NATIVE_SIGNS: Record<string, string> = {
  "\u066B": ".",
  "\u066C": ",",
  "\u066A": "%",
};

/**
 * An amount in Arabic or Persian digits, or with the Arabic separators, read
 * by the rules of every other (2026-12-27). Its digits are shown as printed;
 * the separators are those of the reader's Excel, as they are for any number.
 * Digits of two kinds in one cell are no number, nor is the Arabic comma,
 * which stands for a decimal point in one place and for thousands in another.
 */
function nativeAmount(text: string): SheetNumber | null {
  const plain = text.replace(/[\u066A-\u066C]/g, (sign) => NATIVE_SIGNS[sign]!);
  for (const { digit, zero, shown } of NATIVE_DIGITS) {
    const read = plain.replace(digit, (d) => String(d.charCodeAt(0) - zero));
    if (read === plain) continue;
    if (/\d/.test(plain)) return null;
    const number = amountCell(read);
    return (
      number && {
        value: number.value,
        format: number.format.replace(/(^|;)(?!$)/g, `$1${shown}`),
      }
    );
  }
  return plain === text ? null : amountCell(plain);
}

/** Excel's built-in number formats this writer can use without declaring. */
const BUILT_IN_FORMATS: Record<string, number> = {
  "0": 1,
  "0.00": 2,
  "#,##0": 3,
  "#,##0.00": 4,
  "0%": 9,
  "0.00%": 10,
};
const FIRST_CUSTOM_FORMAT_ID = 164;

/**
 * The workbook's number formats, collected while its sheets are written.
 * Cell style 0 is General; every other style applies one number format.
 */
export class SheetStyles {
  private readonly styles: { format: number; fromRight: boolean }[] = [
    { format: 0, fromRight: false },
  ];
  private readonly custom = new Map<string, number>();
  private readonly known = new Map<string, number>();

  /**
   * The `s` attribute value for a number format, "" being General, and for a
   * cell that starts at the right.
   */
  styleFor(format: string, fromRight = false): number {
    const key = `${fromRight ? "right" : "left"} ${format}`;
    const known = this.known.get(key);
    if (known !== undefined) return known;
    this.styles.push({ format: this.formatId(format), fromRight });
    const style = this.styles.length - 1;
    this.known.set(key, style);
    return style;
  }

  private formatId(format: string): number {
    if (format === "") return 0;
    const known = BUILT_IN_FORMATS[format] ?? this.custom.get(format);
    if (known !== undefined) return known;
    const id = FIRST_CUSTOM_FORMAT_ID + this.custom.size;
    this.custom.set(format, id);
    return id;
  }

  /** `xl/styles.xml`. Always written, so the package never depends on luck. */
  xml(): string {
    const numFmts = this.custom.size
      ? `<numFmts count="${this.custom.size}">${[...this.custom]
          .map(
            ([code, id]) =>
              `<numFmt numFmtId="${id}" formatCode="${xmlEscape(code)}"/>`,
          )
          .join("")}</numFmts>`
      : "";
    const xfs = this.styles
      .map(({ format, fromRight }) => {
        const xf = `<xf numFmtId="${format}" fontId="0" fillId="0" borderId="0" xfId="0"${format === 0 ? "" : ' applyNumberFormat="1"'}`;
        return fromRight
          ? `${xf} applyAlignment="1"><alignment readingOrder="2"/></xf>`
          : `${xf}/>`;
      })
      .join("");
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="${SHEET_MAIN_NS}">${numFmts}<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${this.styles.length}">${xfs}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  }
}

/** The `[Content_Types].xml` override for the part {@link SheetStyles.xml} writes. */
export const STYLES_CONTENT_TYPE_OVERRIDE = `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>`;
/** The workbook relationship to `xl/styles.xml`. */
export function stylesRelationship(id: string): string {
  return `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`;
}

/** One cell: a number when the whole text is one, otherwise the text itself. */
function sheetCell(
  ref: string,
  text: string,
  number: SheetNumber | null,
  fromRight: boolean,
  styles: SheetStyles,
): string {
  if (number) {
    const style = styles.styleFor(number.format, fromRight);
    return `<c r="${ref}" s="${style}"><v>${number.value}</v></c>`;
  }
  const style = fromRight ? ` s="${styles.styleFor("", true)}"` : "";
  return `<c r="${ref}"${style} t="inlineStr"><is><t xml:space="preserve">${xmlEscape(text)}</t></is></c>`;
}

/** The width Excel gives a column that names none, in digits of its font. */
const DEFAULT_COLUMN_WIDTH = 8.43;

/**
 * The column width a number needs. Excel clips text that is too wide, but it
 * replaces a number or a date that is too wide with `########`, and it does
 * not widen a column when it opens a file. Until 2026-12-23 no width was
 * written, so every date and `1,234,567.89` opened as hashes.
 *
 * Two characters beside the printed length cover the cell's padding; four
 * where a month is named, because another language's name can be longer
 * (measured in Excel: Greek needs 19 for `05 February 2026`).
 */
const numberWidth = (text: string, { format }: SheetNumber) =>
  text.length + (format.includes("mmm") ? 4 : 2);

/** `<cols>` for the columns whose widest number does not fit by default. */
function columnsXml(widths: ReadonlyMap<number, number>): string {
  const cols = [...widths]
    .filter(([, width]) => width > DEFAULT_COLUMN_WIDTH)
    .sort(([a], [b]) => a - b)
    .map(
      ([index, width]) =>
        // 255 is the widest column Excel opens.
        `<col min="${index + 1}" max="${index + 1}" width="${Math.min(width, 255)}" customWidth="1"/>`,
    )
    .join("");
  return cols && `<cols>${cols}</cols>`;
}

/**
 * A cell whose value its caller has already read: a number or a date, or, with
 * `number: null`, text that must stay text. A plain string is read here.
 */
export interface ReadCell {
  text: string;
  number: SheetNumber | null;
  /** It starts at the right. Absent, {@link worksheetXml} decides. */
  fromRight?: boolean;
}

/** A sheet that opens with its first column at the right. */
const RIGHT_TO_LEFT_VIEW = `<sheetViews><sheetView rightToLeft="1" workbookViewId="0"/></sheetViews>`;
/** The window such a view names; a workbook without one needs none. */
export const rightToLeftBookView = (
  sheets: readonly { rightToLeft?: boolean }[],
) =>
  sheets.some((sheet) => sheet.rightToLeft)
    ? "<bookViews><workbookView/></bookViews>"
    : "";

/**
 * Does a sheet of several parts start at the right? The side is the whole
 * sheet's, so it is that of most of its filled rows.
 */
export function mostFromRight(
  parts: readonly {
    rows: readonly (readonly unknown[])[];
    rightToLeft?: boolean;
  }[],
): boolean {
  let more = 0;
  for (const { rows, rightToLeft } of parts)
    more += (rightToLeft ? 1 : -1) * rows.filter((r) => r.length > 0).length;
  return more > 0;
}

/** Excel takes the side of a text from its first letter unless it is told. */
const isTextFromRight = (text: string) =>
  HAS_RIGHT_LETTER.test(text) && startsAtRight(text, { fromRight: true });
const HAS_RIGHT_LETTER = /(?=\p{L})[\p{Script=Arabic}\p{Script=Hebrew}]/u;

/** The widest a column is made for its text, in digits of the sheet's font. */
const MAX_TEXT_WIDTH = 60;

/**
 * A worksheet from rows of cells. An empty or missing cell writes nothing, so
 * it stays empty IN ITS OWN COLUMN — the index in the row is the column. A
 * column that holds a number too wide for the default gets its own width; with
 * `fitText`, so does one that holds long text, up to {@link MAX_TEXT_WIDTH}.
 * With `rightToLeft` its column A is at the right, as the page's first is, and
 * so do its texts with more words from the right than from the left start.
 */
export function worksheetXml(
  rows: readonly (readonly (string | ReadCell | null | undefined)[])[],
  styles: SheetStyles,
  {
    fitText = false,
    rightToLeft = false,
  }: { fitText?: boolean; rightToLeft?: boolean } = {},
): string {
  const widths = new Map<number, number>();
  const sheetData = rows
    .map((row, ri) => {
      const cells = row
        .map((cell, ci) => {
          const text = typeof cell === "string" ? cell : cell?.text;
          if (!cell || !text) return "";
          const number =
            typeof cell === "string" ? parseSheetNumber(cell) : cell.number;
          const width = number
            ? numberWidth(text, number)
            : fitText && row.length > 1
              ? Math.min(text.length + 2, MAX_TEXT_WIDTH)
              : 0;
          widths.set(ci, Math.max(widths.get(ci) ?? 0, width));
          const own = typeof cell === "string" ? undefined : cell.fromRight;
          const fromRight =
            own ?? (rightToLeft && !number && isTextFromRight(text));
          return sheetCell(
            `${columnRef(ci)}${ri + 1}`,
            text,
            number,
            fromRight,
            styles,
          );
        })
        .join("");
      return `<row r="${ri + 1}">${cells}</row>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="${SHEET_MAIN_NS}">${rightToLeft ? RIGHT_TO_LEFT_VIEW : ""}${columnsXml(widths)}<sheetData>${sheetData}</sheetData></worksheet>`;
}
