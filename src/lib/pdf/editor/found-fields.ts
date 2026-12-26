import {
  DETECT,
  DETECT_COMBS,
  nameFor,
  overlapsExisting,
  type FieldProposal,
  type Placement,
} from "../form-detect";
import type { DetectReport, PageOutcome } from "../form-detect-read";
import type { ExportFrame } from "./geometry";
import {
  EDITOR_FIELD_LABEL,
  type EditorObject,
  type FieldObject,
  type Rect,
} from "./model";
import type { PageRef, QuarterTurn } from "./pages";

/**
 * Edit PDF's Find fields (audit edit-pdf#5, 2026-12-26): the finder's report,
 * which speaks of the FILE's pages in points from the bottom-left, turned into
 * suggestions on the pages as the editor SHOWS them, in points from the
 * top-left, and the chosen ones into ordinary editor fields.
 *
 * Pure, and loaded only with the panel (`find-fields.tsx`). The finder itself
 * is Create Fillable Forms', unchanged; what differs is here. Held by
 * found-fields.test.ts, and end to end, through the export and back, by
 * found-fields-chain.test.ts.
 */

/** Why a row says more than its kind and label. */
export type FoundNote = "choice" | "no-limit" | "no-name";

/** One suggestion, on the displayed page it belongs to. */
export interface FoundField {
  key: string;
  /** 0-based page as displayed. */
  page: number;
  /** Viewer points: top-left origin, the displayed page's frame. */
  rect: Rect;
  fieldType: "text" | "checkbox" | "signature";
  label: string | null;
  multiline: boolean;
  notes: FoundNote[];
}

type BoundsOf = (obj: EditorObject) => Rect;

/**
 * What the finder is told of the pages: the turn each one was given here, or
 * null for a page that was deleted, which it then leaves alone.
 */
export function turnsOf(
  pages: readonly PageRef[],
): (page: number) => QuarterTurn | null {
  const turns = new Map(
    pages.flatMap((p) => (p.source === null ? [] : [[p.source + 1, p.rotate]])),
  );
  return (page) => turns.get(page) ?? null;
}

/**
 * Does this object fill the place it stands on? Text, pictures, marks,
 * fields and covers do. A mark-up over words (a highlight, the highlighter
 * pen, a comment), a link, a line and a shape do not: a rectangle drawn round
 * a section would hide every blank in it.
 */
function takesPlace(obj: EditorObject): boolean {
  switch (obj.kind) {
    case "text":
    case "textedit":
    case "image":
    case "signature":
    case "mark":
    case "field":
    case "whiteout":
    case "redact":
      return true;
    case "ink":
      return !obj.highlighter;
    default:
      return false;
  }
}

/** Where a label stops naming the thing: "Signature OF applicant". */
const PREPOSITIONS = new Set(
  "of by for on in at to from with under over above below before after".split(
    " ",
  ),
);

/**
 * Is this the label of a line to sign on? Its head noun is "signature":
 * "Applicant's signature", "Signature of parent". "Date of signature",
 * "Signature date" and "Signed by" are not: a date and a name go there. Of 20
 * wordings tried it is wrong on one, "Email signature". What it does not
 * know is left out and said, never guessed at with one more word.
 */
export function namesSignature(label: string | null): boolean {
  const words = (label ?? "")
    .toLowerCase()
    .replace(/\([^)]*\)/g, " ")
    .replace(/[^\p{L}\p{M}' ’-]+/gu, " ")
    .trim()
    .split(/\s+/);
  const all = words.join(" ");
  if (all === "signed" || all === "sign here") return true;
  const cut = words.findIndex((w) => PREPOSITIONS.has(w));
  const head = words[(cut < 0 ? words.length : cut) - 1];
  return head === "signature" || head === "signatures";
}

/** What is placed already, as the finder takes it: the file's page, y up. */
export function placedDrafts(
  objects: readonly EditorObject[],
  pages: readonly PageRef[],
  frames: readonly ExportFrame[],
  boundsOf: BoundsOf,
): Placement[] {
  return objects.flatMap((obj) => {
    const source = pages[obj.page]?.source ?? null;
    const frame = frames[obj.page];
    if (source === null || !frame || !takesPlace(obj)) return [];
    const b = boundsOf(obj);
    return [
      {
        page: source + 1,
        x: b.x,
        y: frame.height - b.y - b.height,
        width: b.width,
        height: b.height,
      },
    ];
  });
}

/** Was the name read from the label, or is it only a number? */
function nameless(label: string | null, type: "text" | "checkbox"): boolean {
  const none: ReadonlySet<string> = new Set();
  return nameFor(label, type, none, 1) !== nameFor(label, type, none, 2);
}

/** A page's box may be a rounding step smaller than the field on it. */
const FIT_EPS = 0.5;

/**
 * The report's proposals on the pages displayed now. A page that was deleted
 * has no place to put them; a single-choice column becomes one checkbox for
 * each printed square, since a radio group would print its choices again.
 */
export function suggestionsFrom(
  report: DetectReport,
  pages: readonly PageRef[],
  frames: readonly ExportFrame[],
): FoundField[] {
  const out: FoundField[] = [];
  const add = (p: FieldProposal, fieldType: FoundField["fieldType"]) => {
    const page = pages.findIndex((r) => r.source === p.page - 1);
    const frame = frames[page];
    if (page < 0 || !frame) return;
    const choices = p.type === "radio" ? (p.options ?? []) : [p.label];
    choices.forEach((label, i) => {
      const y =
        frame.height -
        p.y -
        p.height +
        i * (p.height + DETECT_COMBS.RADIO_STACK_GAP);
      if (
        p.x < -FIT_EPS ||
        y < -FIT_EPS ||
        p.x + p.width > frame.width + FIT_EPS ||
        y + p.height > frame.height + FIT_EPS
      )
        return;
      const notes: FoundNote[] = [];
      if (p.type === "radio") notes.push("choice");
      if (p.maxLength !== undefined) notes.push("no-limit");
      if (nameless(label, fieldType === "checkbox" ? "checkbox" : "text"))
        notes.push("no-name");
      out.push({
        key: p.type === "radio" ? `${p.key}:${i}` : p.key,
        page,
        rect: { x: p.x, y, width: p.width, height: p.height },
        fieldType,
        label,
        multiline: p.multiline === true,
        notes,
      });
    });
  };
  for (const p of report.pages)
    if (p.outcome === "found")
      for (const q of p.proposals)
        add(q, q.type === "text" ? "text" : "checkbox");
  for (const p of report.signatures?.offered ?? []) add(p, "signature");
  // As a reader goes down the page, page after page as displayed.
  return out.sort(
    (a, b) => a.page - b.page || a.rect.y - b.rect.y || a.rect.x - b.rect.x,
  );
}

const edges = (r: Rect) => ({
  x0: r.x,
  y0: r.y,
  x1: r.x + r.width,
  y1: r.y + r.height,
});

/** The suggestions nothing has been placed on since they were found. */
export function stillFree(
  found: readonly FoundField[],
  objects: readonly EditorObject[],
  boundsOf: BoundsOf,
): FoundField[] {
  const taken = new Map<number, ReturnType<typeof edges>[]>();
  for (const obj of objects) {
    if (!takesPlace(obj)) continue;
    const list = taken.get(obj.page) ?? [];
    list.push(edges(boundsOf(obj)));
    taken.set(obj.page, list);
  }
  return found.filter(
    (f) =>
      !taken.get(f.page)?.some((box) => overlapsExisting(edges(f.rect), box)),
  );
}

/** The suggestions as editor fields, each named unlike every other. */
export function toFieldObjects(
  found: readonly FoundField[],
  taken: Iterable<string>,
  newId: () => string,
): FieldObject[] {
  const names = new Set(taken);
  const count = { text: 0, checkbox: 0 };
  return found.map((f) => {
    const type = f.fieldType === "checkbox" ? "checkbox" : "text";
    const name = nameFor(f.label, type, names, ++count[type]);
    names.add(name);
    return {
      id: newId(),
      kind: "field",
      page: f.page,
      ...f.rect,
      fieldType: f.fieldType,
      name,
      options: [],
      value: "",
      checked: false,
      multiline: f.multiline,
    };
  });
}

/* ------------------------------------------------------------------ *
 *  In words
 * ------------------------------------------------------------------ */

const NOTE_WORDS: Record<FoundNote, string> = {
  choice: "one of several choices, added as separate checkboxes",
  "no-limit": "no character limit",
  "no-name": "no name was read",
};

/** "Text field, Full name", with what a visitor would not expect in brackets. */
export function rowWords(f: FoundField): string {
  const notes = f.notes.map((n) => NOTE_WORDS[n]).join("; ");
  return `${EDITOR_FIELD_LABEL[f.fieldType]}, ${f.label ?? "no label"}${
    notes ? ` (${notes})` : ""
  }`;
}

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export const addWords = (n: number) => `Add ${plural(n, "field", "fields")}`;

/** "page 3", "pages 3 and 4", "pages 2, 5 to 9 and 12". */
export function pagesWord(pages: readonly number[]): string {
  const sorted = [...new Set(pages)].sort((a, b) => a - b);
  if (sorted.length === 1) return `page ${sorted[0]}`;
  const parts: string[] = [];
  for (let i = 0; i < sorted.length;) {
    let j = i;
    while (sorted[j + 1] === sorted[j]! + 1) j++;
    if (j - i >= 2) parts.push(`${sorted[i]} to ${sorted[j]}`);
    else for (let k = i; k <= j; k++) parts.push(String(sorted[k]));
    i = j + 1;
  }
  return `pages ${
    parts.length === 1
      ? parts[0]
      : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`
  }`;
}

/** Since the search, something was placed on `n` of the places it found. */
export const filledWords = (n: number) =>
  `${plural(n, "place now has", "places now have")} something you put on ${n === 1 ? "it, so it is" : "them, so they are"} off the list.`;

/** By the Apply button: `n` places are ticked, and no field is added yet. */
export const waitingWords = (n: number) =>
  `${plural(n, "suggested field is", "suggested fields are")} not added yet: check ${n === 1 ? "it" : "them"}, then press “${addWords(n)}”.`;

export const FOUND_MISSES =
  "It can miss a field or suggest a wrong one, so check each page and add what is missing from Forms.";
export const PAGES_CHANGED = "The pages changed. Press Find fields again.";

/**
 * What the run did, page by page as DISPLAYED: a page is named by the number
 * it has now, and a deleted page is not named at all. So nothing here reads
 * `report.counts`, which counts the deleted pages too.
 */
export function foundWords(
  report: DetectReport,
  pages: readonly PageRef[],
  found: readonly FoundField[],
): string[] {
  const shownAs = new Map(
    pages.flatMap((p, i) => (p.source === null ? [] : [[p.source + 1, i + 1]])),
  );
  const on = (test: (p: PageOutcome) => boolean) =>
    report.pages.flatMap((p) => {
      const shown = shownAs.get(p.page);
      return shown !== undefined && test(p) ? [shown] : [];
    });
  const shown = (e: { page: number }) => shownAs.has(e.page);
  const passed = (...rules: string[]) =>
    report.excluded.filter((e) => rules.includes(e.rule) && shown(e)).length;
  // Both are among the lines the signature rule counted as passed over.
  const { offered = [], taken: signed = [] } = report.signatures ?? {};
  const signedAlready = signed.filter(shown).length;
  const lines: string[] = [];

  const withFields = new Set(found.map((f) => f.page)).size;
  if (found.length === 0)
    lines.push(
      "Found nothing to suggest, so add each field the form needs from Forms.",
    );
  else
    lines.push(
      `Found ${plural(found.length, "possible field", "possible fields")}${
        pages.length > 1 ? ` on ${withFields} of ${pages.length} pages` : ""
      }: check each one, untick what is wrong, then press Add.`,
    );
  // A signature field is suggested apart from the page's outcome.
  const suggestedOn = new Set(found.map((f) => pages[f.page]?.source));
  const quiet = on(
    (p) => p.outcome === "no-candidates" && !suggestedOn.has(p.page - 1),
  );
  if (quiet.length > 0 && found.length > 0)
    lines.push(
      `Nothing was suggested on ${pagesWord(quiet)}: check ${quiet.length === 1 ? "it" : "them"} and add any field by hand.`,
    );
  const scans = on((p) => p.outcome === "no-text-layer");
  if (scans.length > 0)
    lines.push(
      scans.length === 1
        ? `${cap(pagesWord(scans))} is only a picture, with no text to read, so it was not searched: add its fields by hand.`
        : `${cap(pagesWord(scans))} are only pictures, with no text to read, so they were not searched: add their fields by hand.`,
    );
  const bare = on((p) => p.outcome === "nothing-drawn");
  if (bare.length > 0)
    lines.push(
      `Nothing could be read on ${pagesWord(bare)}: it may be blank or damaged, so add any field it needs by hand.`,
    );
  const turned = on((p) => p.outcome === "turned-content");
  if (turned.length > 0)
    lines.push(
      `The writing on ${pagesWord(turned)} shows sideways or upside down, which Find fields cannot read: turn ${turned.length === 1 ? "that page" : "those pages"} upright in the page list and press Find fields again, or add ${turned.length === 1 ? "its" : "their"} fields by hand.`,
    );
  const unread = on((p) => p.outcome === "unread");
  if (unread.length > 0)
    lines.push(
      `${cap(pagesWord(unread))} could not be read: add ${unread.length === 1 ? "its" : "their"} fields by hand.`,
    );
  const complex = on(
    (p) => p.outcome === "skipped" && p.reason === "too-complex",
  );
  if (complex.length > 0)
    lines.push(
      `${cap(pagesWord(complex))} ${complex.length === 1 ? "has too many drawn lines to search: add its" : "have too many drawn lines to search: add their"} fields by hand.`,
    );
  const late = on((p) => p.outcome === "skipped" && p.reason === "page-cap");
  if (late.length > 0)
    lines.push(
      `At most ${DETECT.CAPS.pages} pages are searched, so ${pagesWord(late)} ${late.length === 1 ? "was" : "were"} not: add ${late.length === 1 ? "its" : "their"} fields by hand.`,
    );
  const taken = passed("existing-field", "existing-draft") + signedAlready;
  if (taken > 0)
    lines.push(
      `${plural(taken, "blank already has", "blanks already have")} a field or something you placed on ${taken === 1 ? "it, so it was" : "them, so they were"} left alone.`,
    );
  const signing =
    passed("signature") - offered.filter(shown).length - signedAlready;
  if (signing > 0)
    lines.push(
      `${plural(signing, "line that mentions signing was", "lines that mention signing were")} left out: add a signature field from Forms if you need one.`,
    );
  const sideways = passed("rotated-label");
  if (sideways > 0)
    lines.push(
      `${plural(sideways, "line has", "lines have")} a label that is not upright, so ${sideways === 1 ? "it was" : "they were"} left out: add ${sideways === 1 ? "it" : "those"} by hand.`,
    );
  const tables = passed("large-table");
  if (tables > 0)
    lines.push(
      `${plural(tables, "table has", "tables have")} more than 200 empty cells, too many to suggest one by one: add ${tables === 1 ? "its" : "their"} fields by hand.`,
    );
  const short = on(
    (p) =>
      p.outcome === "capped" || (p.outcome === "found" && (p.leftOut ?? 0) > 0),
  );
  if (short.length > 0)
    lines.push(
      `More blanks were left out on ${pagesWord(short)}, as at most 60 are suggested on a page and 300 in all: check ${short.length === 1 ? "that page" : "those pages"} and add the rest by hand.`,
    );
  return lines;
}
