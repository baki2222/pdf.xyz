import { BATCH_LIMITS } from "@/lib/batch/limits";
import {
  normalizeWebpageAddress,
  webpageAddressProblem,
} from "../../webpage-address";

/**
 * Webpage to PDF's list of addresses, read the way it is typed or pasted
 * (audit webpage-to-pdf#6): one per line, or several on a line, with the
 * bullets, numbers and words a copied list carries. Each address goes
 * through the single field's own two functions, so a list takes exactly what
 * the field takes and refuses it in the same words. Nothing typed is dropped
 * without a word: every entry is either sent or listed with its reason.
 */

/** How many addresses one list takes: a worker batch's own number. */
export const MAX_WEBPAGE_ADDRESSES = BATCH_LIMITS.workerMaxFiles;

/** Entries read from one list; what is past it is counted, never listed. */
export const MAX_READ_ENTRIES = 200;

export interface RefusedAddress {
  /** 1-based line of the list. */
  line: number;
  /** As typed. */
  text: string;
  reason: string;
  /** No page of its own is missing: a repeat, or a word beside an address. */
  noPage?: true;
}

export interface WebpageAddressList {
  /** What Run sends, in the order given. */
  accepted: { line: number; address: string }[];
  refused: RefusedAddress[];
  /** Entries past {@link MAX_READ_ENTRIES}, not looked at. */
  unread: number;
  /** What this run has no room for, in order: past `max`, and unread. */
  waiting: string[];
}

/** "- ", "* ", "3. ", "3) " in front of a list's line. */
const BULLET = /^\s*(?:[-*\u2022\u2013]|\d{1,3}[.)])\s+/;
/** Between two addresses on one line: space, or a comma or semicolon that ends one. */
const BETWEEN = /[\s\u00a0]+|[,;](?=\s|$|https?:\/\/)/i;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;
const WEB_SCHEME = /^https?:\/\//i;
/** `example.com`, `example.com/page`: an address with its scheme left off. */
const BARE_HOST = /^[^\s:/?#.]+(?:\.[^\s:/?#.]+)+(?:[:/?#]|$)/;

/** `12.04.2025`, `19.99`: a date or a price. No site's name ends in a digit. */
const NUMBER = /^[^/?#]*\.\d[^./?#]*$/;
const IPV4 = /^\d+(?:\.\d+){3}$/;
/** `Annual Report 2024.pdf`: a file's name, whose spaces were in the link. */
const FILE_NAME =
  /\.(?:pdf|html?|php|aspx?|docx?|xlsx?|pptx?|txt|csv|jpe?g|png)$/i;
/** A link that already ends in a file's name, or that is a site alone. */
const COMPLETE_LINK = /^https?:\/\/[^/]+\/?$|\/$|\.[a-z][a-z0-9]{1,4}$|[?#]/i;

const NEXT_TO_ADDRESS =
  "It is beside a full address, so it was read as a note. If it is a page, put it on a line of its own.";
const AFTER_ADDRESS =
  "It is after the address, so it was read as a note. If it is part of the address, write each space as %20.";

interface Entry {
  text: string;
  /** Read as words beside an address, never as one: why. */
  note?: string;
}

/**
 * An address without what a sentence or a mail put around it: quotes and
 * brackets, and the full stop or comma after it. A bracket the address opened
 * itself stays (`/wiki/Foo_(bar)`), and so does the last dot of an address
 * that stands alone (`/wiki/Apple_Inc.`).
 */
function unwrap(part: string, inSentence: boolean): string {
  const open = /^[<"'(\u201c\u2018]+(?=\S)/.exec(part)?.[0].length ?? 0;
  let out = part.slice(open);
  let around = open;
  for (;;) {
    const last = out.at(-1) ?? "";
    const closes =
      /[>"'\u201d\u2019]/.test(last) ||
      (last === ")" && out.split(")").length > out.split("(").length);
    if (closes) around -= 1;
    else if (
      !/[.,;:!?\u2026]/.test(last) ||
      !(around > 0 || (open === 0 && inSentence))
    )
      return out;
    out = out.slice(0, -1);
  }
}

const isWeb = (part: string) => WEB_SCHEME.test(part);

/** One cell of a pasted table, or a whole line, on a line that has a link. */
function besideLink(cell: string): Entry[] {
  const raw = cell.split(BETWEEN).filter((part) => part !== "");
  const parts = raw
    .map((part) => unwrap(part, raw.length > 1))
    .filter((part) => part !== "");
  const links = parts.filter(isWeb).length;
  // "See https://a.example/terms or form.pdf" names two things.
  const leads = parts.length > 0 && isWeb(parts[0]!);
  const out: Entry[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    if (!isWeb(part)) {
      if (HAS_SCHEME.test(part)) out.push({ text: part });
      else if (BARE_HOST.test(part) && (IPV4.test(part) || !NUMBER.test(part)))
        out.push({ text: part, note: NEXT_TO_ADDRESS });
      continue;
    }
    // The words up to the next link, and how they were typed.
    let end = i + 1;
    while (end < parts.length && !isWeb(parts[end]!)) end += 1;
    const rest = parts.slice(i + 1, end).join(" ");
    const whole = `${part} ${rest}`;
    if (rest !== "" && !COMPLETE_LINK.test(part) && cell.includes(whole)) {
      // The single field sends a link with a space in it whole.
      if (leads && FILE_NAME.test(rest)) {
        out.push({ text: whole });
        i = end - 1;
        continue;
      }
      if (leads && links === 1 && !BARE_HOST.test(parts[i + 1]!)) {
        out.push({ text: part }, { text: rest, note: AFTER_ADDRESS });
        i = end - 1;
        continue;
      }
    }
    out.push({ text: part });
  }
  return out;
}

/** The entries of one line. */
function entriesOf(line: string): Entry[] {
  const text = line.replace(BULLET, "").trim();
  if (text === "") return [];
  const parts = text
    .split(BETWEEN)
    .filter((part) => part !== "")
    .map((part) => unwrap(part, false))
    .filter((part) => part !== "");
  // "Terms: https://example.com/terms": the words name the link beside them.
  // A table's cells are read one by one: a word is beside its own cell's link.
  if (parts.length > 1 && parts.some(isWeb))
    return text.split("\t").flatMap(besideLink);
  if (parts.length < 2) return parts.map((part) => ({ text: part }));
  const places = parts.filter((part) => IPV4.test(part) || !NUMBER.test(part));
  // Words with no address among them stay one entry, refused as one.
  return places.length > 0 &&
    places.every((part) => HAS_SCHEME.test(part) || BARE_HOST.test(part))
    ? places.map((part) => ({ text: part }))
    : [{ text }];
}

/** Two spellings of one address (`EXAMPLE.com`, `example.com/`) are one page. */
const sameKey = (address: string) => new URL(address).href;

export function overCountAddress(max: number): string {
  return `One run takes up to ${max} addresses. Run this one in another.`;
}

export function readWebpageAddresses(
  text: string,
  max: number = MAX_WEBPAGE_ADDRESSES,
): WebpageAddressList {
  const accepted: WebpageAddressList["accepted"] = [];
  const refused: RefusedAddress[] = [];
  const waiting: string[] = [];
  const seen = new Map<string, number>();
  let read = 0;
  let unread = 0;
  text.split(/\r\n?|\n/).forEach((raw, i) => {
    const line = i + 1;
    for (const { text: entry, note } of entriesOf(raw)) {
      if (read >= MAX_READ_ENTRIES) {
        if (note !== undefined) continue;
        unread += 1;
        waiting.push(entry);
        continue;
      }
      read += 1;
      if (note !== undefined) {
        refused.push({ line, text: entry, reason: note, noPage: true });
        continue;
      }
      const address = normalizeWebpageAddress(entry);
      const problem = webpageAddressProblem(address);
      if (problem !== null) {
        refused.push({ line, text: entry, reason: problem });
        continue;
      }
      const key = sameKey(address);
      const first = seen.get(key);
      if (first !== undefined) {
        refused.push({
          line,
          text: entry,
          reason: `The same address is on line ${first}, so it is read once.`,
          noPage: true,
        });
        continue;
      }
      seen.set(key, line);
      if (accepted.length >= max) {
        refused.push({ line, text: entry, reason: overCountAddress(max) });
        waiting.push(entry);
        continue;
      }
      accepted.push({ line, address });
    }
  });
  return { accepted, refused, unread, waiting };
}
