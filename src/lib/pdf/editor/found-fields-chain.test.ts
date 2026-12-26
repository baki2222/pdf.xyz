// @native-canvas
import { describe, expect, it } from "vitest";
import {
  PDFDocument,
  StandardFonts,
  degrees,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";
import { DETECT_CASES, legacyPdfjs } from "@/tests/form-detect-fixtures";
import { exportEditedPdf, readExportFrames } from "../editor-export";
import { detectFormFields } from "../form-detect-read";
import {
  foundWords,
  namesSignature,
  placedDrafts,
  stillFree,
  suggestionsFrom,
  toFieldObjects,
  turnsOf,
} from "./found-fields";
import { EMPTY_HISTORY, commit, redo, undo } from "./history";
import { objectBounds, type EditorObject, type Rect } from "./model";
import { displayFrames, sourcePages, type PageRef } from "./pages";

/**
 * Edit PDF's Find fields as one chain: a real file, a page list a visitor
 * rearranged, the real reader, the editor's objects, the real export, and
 * the widgets read back by pdf.js. Each printed line's place is written down
 * from the drawing, never read from the finder. Two boundaries can each pass
 * their own tests while the path through them puts every field on the wrong
 * page.
 */

const SIZE = 12;
interface Printed {
  /** Points from the page's visible bottom-left, as drawn. */
  x0: number;
  x1: number;
  y: number;
}

/** Labelled lines at `ys`, moved by (dx, dy) for a page whose box is inset. */
function lines(
  page: PDFPage,
  font: PDFFont,
  labels: string[],
  ys: number[],
  [dx, dy] = [0, 0],
): Printed[] {
  return labels.map((label, i) => {
    const y = ys[i]!;
    page.drawText(label, { x: 72 + dx, y: y + dy, size: SIZE, font });
    const x0 = 72 + font.widthOfTextAtSize(label, SIZE) + 6;
    page.drawLine({
      start: { x: x0 + dx, y: y + dy },
      end: { x: 400 + dx, y: y + dy },
      thickness: 0.75,
    });
    return { x0, x1: 400, y };
  });
}

/** Four forms: upright, saved sideways, cropped, and one to delete. */
async function file() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const upright = doc.addPage([612, 792]);
  const a = lines(upright, font, ["Full name:", "Email:"], [650, 610]);
  // Drawn upright and saved with a quarter turn: it shows sideways, until
  // the visitor turns it back in the editor.
  const sideways = doc.addPage([612, 792]);
  sideways.setRotation(degrees(90));
  const b = lines(
    sideways,
    font,
    ["Street:", "Town:", "Phone:"],
    [500, 460, 420],
  );
  const inset = doc.addPage([612, 792]);
  inset.setCropBox(40, 30, 540, 700);
  const c = lines(inset, font, ["Company:"], [300], [40, 30]);
  const gone = doc.addPage([612, 792]);
  lines(gone, font, ["Reference:"], [200]);
  return { bytes: await doc.save(), a, b, c };
}

const S = sourcePages(4);
/** Displayed: the inset page, a blank one, the sideways one put upright, the first. */
const PAGES: PageRef[] = [
  S[2]!,
  { id: "blank", source: null, rotate: 0, size: { width: 595, height: 842 } },
  { ...S[1]!, rotate: 270 },
  S[0]!,
];

let n = 0;
const newId = () => `f${++n}`;
// One line of 14 pt text; no font is measured here.
const boundsOf = (o: EditorObject): Rect => objectBounds(o, () => 16.8);

async function find(
  bytes: Uint8Array,
  pages: PageRef[],
  objects: EditorObject[] = [],
) {
  const frames = displayFrames(pages, await readExportFrames(bytes));
  const report = await detectFormFields(bytes, {
    loadReader: legacyPdfjs,
    turn: turnsOf(pages),
    signatures: namesSignature,
    drafts: placedDrafts(objects, pages, frames, boundsOf),
  });
  return { report, frames, list: suggestionsFrom(report, pages, frames) };
}

/** Every widget as a reader shows it: bottom-left points of the shown page. */
async function widgets(bytes: Uint8Array) {
  const pdfjs = (await legacyPdfjs()) as unknown as typeof import("pdfjs-dist");
  const task = pdfjs.getDocument({ data: bytes.slice(), verbosity: 0 });
  const doc = await task.promise;
  const out: { x0: number; x1: number; y0: number; y1: number }[][] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    const own = (await page.getAnnotations()) as {
      subtype: string;
      rect: number[];
    }[];
    out.push(
      own
        .filter((w) => w.subtype === "Widget")
        .map(({ rect: [l, b, r, t] }) => {
          const [xa, ya] = vp.convertToViewportPoint(l!, b!) as number[];
          const [xb, yb] = vp.convertToViewportPoint(r!, t!) as number[];
          return {
            x0: Math.min(xa!, xb!),
            x1: Math.max(xa!, xb!),
            y0: vp.height - Math.max(ya!, yb!),
            y1: vp.height - Math.min(ya!, yb!),
          };
        })
        .sort((p, q) => q.y0 - p.y0),
    );
  }
  await task.destroy();
  return out;
}

/** On its line: from its start to its end, and standing on it. */
function onTheLine(
  w: Awaited<ReturnType<typeof widgets>>[number],
  p: Printed[],
) {
  expect(w).toHaveLength(p.length);
  w.forEach((f, i) => {
    const l = p[i]!;
    expect(Math.abs(f.x0 - l.x0), "its left end").toBeLessThanOrEqual(6);
    expect(Math.abs(f.x1 - l.x1), "its right end").toBeLessThanOrEqual(6);
    expect(f.y0 - l.y, "it stands on the line").toBeGreaterThan(-4);
    expect(f.y0 - l.y).toBeLessThan(4);
    expect(f.y1 - f.y0).toBeGreaterThan(8);
  });
}

describe("Find fields, from the file to the saved file", () => {
  it("each field is on its printed line, on a page that was moved, turned or cropped", async () => {
    const { bytes, a, b, c } = await file();
    const { list } = await find(bytes, PAGES);
    expect(list.map((f) => [f.page, f.label])).toEqual([
      [0, "Company"],
      [2, "Street"],
      [2, "Town"],
      [2, "Phone"],
      [3, "Full name"],
      [3, "Email"],
    ]);
    const out = await exportEditedPdf(
      bytes,
      toFieldObjects(list, [], newId),
      undefined,
      { pages: PAGES },
    );
    const [inset, blank, sideways, upright] = await widgets(out.bytes);
    onTheLine(inset!, c);
    expect(blank).toEqual([]);
    onTheLine(sideways!, b);
    onTheLine(upright!, a);
  });

  it("control: the same sideways page, not turned back, gives nothing", async () => {
    const { bytes } = await file();
    const { report, list } = await find(bytes, S);
    expect(report.pages[1]!.outcome).toBe("turned-content");
    expect(list.filter((f) => f.page === 1)).toEqual([]);
  });

  it("R1: finding changes nothing, and one undo takes all of them back", async () => {
    const { bytes } = await file();
    const before = { objects: [] as EditorObject[], history: EMPTY_HISTORY };
    const copy = bytes.slice();
    const { list } = await find(bytes, PAGES);
    expect(bytes).toEqual(copy);
    const fields = toFieldObjects(list, [], newId);
    const added = commit(before.objects, before.history, {
      label: "Add",
      changes: fields.map((after, at) => ({
        id: after.id,
        before: null,
        after,
        at,
      })),
    });
    expect(added.objects).toEqual(fields);
    const back = undo(added.objects, added.history);
    expect(back.objects).toEqual([]);
    expect(back.history.past).toEqual([]);
    expect(redo(back.objects, back.history).objects).toEqual(fields);
  });
});

describe("R3: what is placed already is not suggested over", () => {
  const text = (over: Partial<EditorObject>) =>
    ({
      id: "t",
      kind: "text",
      page: 0,
      x: 145,
      y: 792 - 650 - 14,
      width: 90,
      text: "Ada",
      font: "helvetica",
      size: 14,
      bold: false,
      italic: false,
      underline: false,
      align: "left",
      color: "#000000",
      lineHeight: 1.2,
      ...over,
    }) as unknown as EditorObject;

  it("a typed answer hides its own line, and the next is still offered", async () => {
    const { bytes } = await file();
    const labels = async (o: EditorObject[]) =>
      (await find(bytes, [S[0]!], o)).list.map((f) => f.label);
    expect(await labels([])).toEqual(["Full name", "Email"]);
    expect(await labels([text({})])).toEqual(["Email"]);
    // Placed after the search: the same answer from the list on screen.
    const { list } = await find(bytes, [S[0]!]);
    expect(stillFree(list, [text({})], boundsOf).map((f) => f.label)).toEqual([
      "Email",
    ]);
    // A frame drawn round the section is not an answer.
    const frame = {
      id: "s",
      kind: "shape",
      page: 0,
      x: 60,
      y: 100,
      width: 400,
      height: 120,
    } as unknown as EditorObject;
    expect(await labels([frame])).toEqual(["Full name", "Email"]);
  });
});

describe("a page deleted in the editor takes no share of the search", () => {
  /** Pages of labelled lines, 30 to a column. */
  const form = async (pages: number, perPage: number) => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    for (let k = 0; k < pages; k++) {
      const page = doc.addPage([612, 792]);
      for (let i = 0; i < perPage; i++) {
        const label = `Item ${k + 1} ${i + 1}:`;
        const x = 40 + Math.floor(i / 30) * 280;
        // A line at one height on every page is a running header.
        const y = 750 - (i % 30) * 24 - (perPage === 1 ? (k * 13) % 600 : 0);
        page.drawText(label, { x, y, size: 10, font });
        page.drawLine({
          start: { x: x + font.widthOfTextAtSize(label, 10) + 6, y },
          end: { x: x + 250, y },
          thickness: 0.75,
        });
      }
    }
    return doc.save();
  };

  // Until 2026-12-26 the five deleted pages used up the 300 fields of a
  // search, and the page that was left got 20 of its own.
  it("the page that is left gets all it would get alone, and no false reason", async () => {
    const bytes = await form(6, 58);
    const all = sourcePages(6);
    const whole = await find(bytes, all);
    // Control: with nothing deleted, the last page is the one cut short.
    const onLast = whole.list.filter((f) => f.page === 5).length;
    const onFirst = whole.list.filter((f) => f.page === 0).length;
    expect(onLast).toBeLessThan(onFirst);

    const left = [all[5]!];
    const { list, report } = await find(bytes, left);
    const alone = await PDFDocument.create();
    const [only] = await alone.copyPages(await PDFDocument.load(bytes), [5]);
    alone.addPage(only);
    const own = await find(await alone.save(), sourcePages(1));
    expect(own.list.length).toBeGreaterThan(50);
    expect(list.map((f) => [f.label, f.rect])).toEqual(
      own.list.map((f) => [f.label, f.rect]),
    );
    expect(list.every((f) => f.label!.startsWith("Item 6"))).toBe(true);
    expect(report.pages.map((p) => p.page)).toEqual([6]);
    expect(foundWords(report, left, list).join(" ")).not.toContain("left out");
  });

  it("the 50 pages that are searched are pages that are still there", async () => {
    const bytes = await form(53, 1);
    const all = sourcePages(53);
    const seen: number[] = [];
    const left = all.slice(50);
    const report = await detectFormFields(bytes, {
      loadReader: legacyPdfjs,
      turn: turnsOf(left),
      onPage: (_, total) => seen.push(total),
    });
    expect(report.pages.map((p) => [p.page, p.outcome])).toEqual([
      [51, "found"],
      [52, "found"],
      [53, "found"],
    ]);
    // "Looking at page 1 of 3".
    expect(seen).toEqual([3, 3, 3]);
    // Control: nothing deleted, and the last three are past the limit.
    const { report: whole, list } = await find(bytes, all);
    expect(foundWords(whole, all, list).join(" ")).toContain(
      "At most 50 pages are searched, so pages 51 to 53 were not",
    );
  });
});

describe("R2: the `turn` option of the reader", () => {
  it.each([90, 180, 270] as const)(
    "a page saved %i degrees round and turned back reads as the upright one",
    async (r) => {
      const make = async (turn: number) => {
        const doc = await PDFDocument.create();
        const font = await doc.embedFont(StandardFonts.Helvetica);
        const page = doc.addPage([612, 792]);
        page.setRotation(degrees(turn));
        lines(page, font, ["Full name:", "Email:"], [650, 610]);
        return doc.save();
      };
      const read = async (bytes: Uint8Array, turn?: 0 | 90 | 180 | 270) =>
        (
          await detectFormFields(bytes, {
            loadReader: legacyPdfjs,
            ...(turn === undefined ? {} : { turn: () => turn }),
          })
        ).pages[0]!;
      const upright = await read(await make(0));
      expect(upright.outcome).toBe("found");
      const saved = await make(r);
      expect(await read(saved, (360 - r) as 90 | 180 | 270)).toEqual(upright);
      expect((await read(saved)).outcome).not.toBe("found");
      expect(await read(saved)).toEqual(await read(saved, 0));
    },
  );

  it("without it pdf.js is asked as before: no rotation is named", async () => {
    const asked: object[] = [];
    const spying = async () => {
      const real = await legacyPdfjs();
      return {
        ...real,
        OPS: real.OPS,
        getDocument: (src: never) => {
          const task = real.getDocument(src) as unknown as {
            promise: Promise<{ getPage: (n: number) => Promise<unknown> }>;
          };
          void task.promise.then((doc) => {
            const getPage = doc.getPage.bind(doc);
            doc.getPage = async (i) => {
              const page = (await getPage(i)) as {
                getViewport: (v: object) => unknown;
              };
              const own = page.getViewport.bind(page);
              page.getViewport = (v) => (asked.push(v), own(v));
              return page;
            };
          });
          return task;
        },
      } as unknown as Awaited<ReturnType<typeof legacyPdfjs>>;
    };
    const { bytes } = await file();
    await detectFormFields(bytes, { loadReader: spying });
    expect(asked.length).toBeGreaterThanOrEqual(4);
    for (const v of asked) expect(v).not.toHaveProperty("rotation");
    // Control: the spy sees it when it is asked for.
    asked.length = 0;
    await detectFormFields(bytes, { loadReader: spying, turn: () => 0 });
    expect(asked.some((v) => "rotation" in v)).toBe(true);
  });
});

describe("R4: a line to sign on becomes a signature field", () => {
  /** One page of labelled lines, 40 pt apart from the top. */
  const form = async (labels: string[], more?: (page: PDFPage) => void) => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([612, 792]);
    lines(
      page,
      font,
      labels,
      labels.map((_, i) => 720 - 40 * i),
    );
    more?.(page);
    return doc.save();
  };
  const ONE = sourcePages(1);
  const rows = async (bytes: Uint8Array, objects: EditorObject[] = []) => {
    const { list, report, frames } = await find(bytes, ONE, objects);
    return {
      rows: list.map((f) => `${f.fieldType}: ${f.label}`),
      list,
      frames,
      says: foundWords(report, ONE, list).join(" "),
    };
  };

  it("of the lines that mention signing, only the one that asks for a signature", async () => {
    const release = await rows(
      await form([
        "Signature:",
        "Date signed:",
        "Place signed:",
        "Initials:",
        "Name of person who signed:",
      ]),
    );
    expect(release.rows.filter((r) => /^signature/.test(r))).toEqual([
      "signature: Signature",
    ]);
    expect(release.says).toMatch(/\d lines that mention signing were left out/);

    // Words with "sign" in them that ask for no signature.
    const clinic = await rows(
      await form(["Vital signs:", "Sign in time:", "Road sign number:"]),
    );
    expect(clinic.rows.filter((r) => /^signature/.test(r))).toEqual([]);
  });

  it("a sign-off under a letter, with no label of its own, is not offered", async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([612, 792]);
    page.drawText("Yours sincerely,", { x: 72, y: 600, size: 12, font });
    page.drawLine({ start: { x: 72, y: 540 }, end: { x: 270, y: 540 } });
    page.drawText("Jane Penn, Director", { x: 72, y: 526, size: 12, font });
    expect((await rows(await doc.save())).rows).toEqual([]);
  });

  it("not where a field or a placed signature is already, nor said again", async () => {
    const bytes = await form(["Full name:", "Applicant signature:"]);
    const first = await rows(bytes);
    expect(first.rows).toEqual([
      "text: Full name",
      "signature: Applicant signature",
    ]);
    expect(first.says).not.toContain("signing");
    const fields = toFieldObjects(first.list, [], newId);
    expect(fields[1]!.name).toBe("applicant_signature");
    const again = await rows(bytes, [fields[1]!]);
    expect(again.rows).toEqual(["text: Full name"]);
    expect(again.says).not.toContain("signing");
    expect(again.says).toContain("1 blank already has a field");

    // Written into the file: the reader sees its widget.
    const saved = await exportEditedPdf(bytes, [fields[1]!], undefined, {
      pages: ONE,
    });
    const reopened = await rows(saved.bytes);
    expect(reopened.rows).toEqual(["text: Full name"]);
    expect(reopened.says).not.toContain("signing");
  });

  // A table's signing cell was counted twice, once as the cell and once as
  // the rule of the row, which takes the cell's word as its caption: the
  // field was offered and the panel said the same line had been left out.
  it("a signing cell of a table is offered, and not also said to be left out", async () => {
    const name = ["Name", "Position"];
    const sign = ["Signature", "Date"];
    const place = ["Room", "Floor"];
    const form = async (rows: string[][], pairs: 1 | 2, title: boolean) => {
      const doc = await PDFDocument.create();
      const page = doc.addPage([612, 792]);
      const font = await doc.embedFont(StandardFonts.Helvetica);
      const xs = pairs === 1 ? [72, 300, 540] : [72, 180, 306, 414, 540];
      const n = rows.length + (title ? 1 : 0);
      const H = 40;
      const line = (x0: number, y0: number, x1: number, y1: number) =>
        page.drawLine({
          start: { x: x0, y: y0 },
          end: { x: x1, y: y1 },
          thickness: 0.5,
        });
      for (let r = 0; r <= n; r++) line(72, 700 - H * r, 540, 700 - H * r);
      // Each column line in one piece, and the table taller than an entry
      // box: four sides read as a box take no caption, and the fault does
      // not show.
      for (const x of xs)
        line(x, title && x > 72 && x < 540 ? 700 - H : 700, x, 700 - H * n);
      const put = (s: string, x: number, r: number) =>
        page.drawText(s, { x: x + 4, y: 687 - H * r, size: 10, font });
      if (title) put("Approval", 72, 0);
      rows.forEach((row, r) =>
        row
          .slice(0, pairs)
          .forEach((s, k) => put(s, xs[2 * k]!, r + (title ? 1 : 0))),
      );
      return doc.save();
    };
    for (const [why, rows, signing] of [
      ["in the middle", [name, sign, place], 1],
      ["in the last row", [name, place, sign], 1],
      ["twice", [name, sign, ["Manager signature", "Date"], place], 2],
    ] as const)
      for (const pairs of [1, 2] as const)
        for (const title of [false, true]) {
          const at = `${why}, ${pairs}, ${title}`;
          const { report, frames, list } = await find(
            await form(
              rows.map((r) => [...r]),
              pairs,
              title,
            ),
            ONE,
          );
          expect(list, at).toHaveLength(rows.length * pairs);
          expect(
            list.filter((f) => f.fieldType === "signature"),
            at,
          ).toHaveLength(signing);
          expect(foundWords(report, ONE, list).join(" "), at).not.toContain(
            "left out",
          );
          // Create Fillable Forms counts the same places.
          expect(report.counts.signatureLines, at).toBe(signing);
          expect(frames).toHaveLength(1);
        }
  });

  it("asking for them changes nothing else, on every case of the finder's corpus", async () => {
    const offered: string[] = [];
    let checked = 0;
    for (const c of DETECT_CASES) {
      const bytes = await c.build();
      const o = {
        loadReader: legacyPdfjs,
        drafts: c.drafts,
        disable: new Set(c.disable),
      };
      const plain = await detectFormFields(bytes, o);
      const { signatures, ...rest } = await detectFormFields(bytes, {
        ...o,
        signatures: namesSignature,
      });
      expect(rest, c.id).toEqual(plain);
      checked++;
      for (const p of signatures!.offered) offered.push(`${c.id}: ${p.label}`);
    }
    expect(checked).toBeGreaterThan(200);
    expect(offered).toEqual([
      "N7: Signature",
      "P42: Signature",
      "P47: Signature of applicant",
      "N75: Signatures",
    ]);
  }, 240_000);
});
