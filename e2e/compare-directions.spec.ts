import { mkdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import {
  linesFromRight,
  rightToLeftPdf,
  type DrawnAs,
} from "../src/tests/right-to-left-page";
import { injectAxe } from "./axe-inject";
import { fileInput, waitForHydration } from "./helpers";

/**
 * Two contracts in Arabic, Hebrew or English through Compare PDF, and then
 * what a person sees (2026-12-28).
 *
 * In the list and the HTML download the text is right in the file and was
 * wrong on the screen: "36,000" stood as "000,36", because the hidden words
 * for a screen reader were in the middle of the line, and a browser puts the
 * pieces round such a thing in their own order. So the places of the drawn
 * letters are read, never the text.
 *
 * On the pages each letter that is placed by itself had a ring of its own, 3
 * px thick, and a changed line was a blue block. So the pixels are read.
 */

/** Each line as it was, as it is, and the parts that must be seen in it. */
type Edit = [before: string, after: string, seen: [string, string]];

const ARABIC: Edit[] = [
  [
    "الأجرة السنوية 36,000 ريال",
    "الأجرة السنوية 42,000 ريال",
    ["36,000", "42,000"],
  ],
  [
    "تبدأ المدة من 15/01/2027 لسنة",
    "تبدأ المدة من 15/02/2027 لسنة",
    ["15/01/2027", "15/02/2027"],
  ],
  // These pages have the minus at the left of its number, and so has the list.
  // The browser draws the percent sign of an Arabic line at that side too.
  ["نسبة الخصم 10% من المبلغ", "نسبة الخصم 15% من المبلغ", ["%10", "%15"]],
  [
    "الرصيد في الحساب -1,250.00 ريال",
    "الرصيد في الحساب -1,450.00 ريال",
    ["-1,250.00", "-1,450.00"],
  ],
];
const HEBREW: Edit[] = [
  [
    "דמי השכירות 36,000 שקלים",
    "דמי השכירות 42,000 שקלים",
    ["36,000", "42,000"],
  ],
  [
    "החוזה מתחיל ביום 15/01/2027",
    "החוזה מתחיל ביום 15/02/2027",
    ["15/01/2027", "15/02/2027"],
  ],
  ["הנחה של 10% מהסכום", "הנחה של 15% מהסכום", ["10%", "15%"]],
  [
    "יתרה בחשבון -1,250.00 שקלים",
    "יתרה בחשבון -1,450.00 שקלים",
    ["-1,250.00", "-1,450.00"],
  ],
];
const ENGLISH: Edit[] = [
  [
    "The yearly rent is 36,000 USD",
    "The yearly rent is 42,000 USD",
    ["36,000", "42,000"],
  ],
  [
    "Signed by both in the city of London",
    "Signed by both in the town of London",
    ["city", "town"],
  ],
];

const fromRight = (edits: Edit[], at: 0 | 1, as: DrawnAs) =>
  rightToLeftPdf(
    [
      linesFromRight(
        edits.map((e) => e[at]),
        { step: 30 },
      ),
    ],
    as,
  );

/** English with each letter placed by itself, as some programs write it. */
async function lettersApart(at: 0 | 1): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  // Two fonts in turn: a letter in another font is a piece of its own.
  const fonts = [
    await doc.embedFont(StandardFonts.TimesRoman),
    await doc.embedFont(StandardFonts.TimesRomanBold),
  ];
  const page = doc.addPage([595, 842]);
  ENGLISH.forEach((edit, i) => {
    let x = 60;
    [...edit[at]].forEach((letter, k) => {
      const font = fonts[k % 2]!;
      page.drawText(letter, { x, y: 760 - i * 30, size: 13, font });
      x += font.widthOfTextAtSize(letter, 13) + 0.4;
    });
  });
  return doc.save();
}

async function compared(page: Page, a: Uint8Array, b: Uint8Array) {
  await page.goto("/tools/compare-pdf");
  const input = fileInput(page);
  await waitForHydration(input);
  await input.setInputFiles([
    { name: "a.pdf", mimeType: "application/pdf", buffer: Buffer.from(a) },
    { name: "b.pdf", mimeType: "application/pdf", buffer: Buffer.from(b) },
  ]);
  await expect(
    page.locator("[data-tool-panel]").getByText("2/2 selected"),
  ).toBeVisible();
  await page.getByRole("button", { name: /compare pdfs/i }).click();
  await expect(
    page.getByRole("heading", { name: /differences found/i }),
  ).toBeVisible({ timeout: 30_000 });
}

/** A changed line: what it shows from left to right, and where it stands. */
interface Seen {
  kind: string;
  shown: string;
  /** Room at the left and at the right of the words, in px. */
  left: number;
  right: number;
}

/** The drawn letters of each row, by their places. Clipped words are not seen. */
const seenIn = (rows: Locator): Promise<Seen[]> =>
  rows.evaluateAll((els) =>
    els.map((row) => {
      const letters: { x: number; end: number; y: number; ch: string }[] = [];
      const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const node = walk.currentNode as Text;
        if (node.parentElement!.closest(".sr-only, .sr, .m, td:first-child"))
          continue;
        for (let i = 0; i < node.data.length; i++) {
          const range = document.createRange();
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const r = range.getClientRects()[0];
          if (r)
            letters.push({
              x: r.left,
              end: r.right,
              y: Math.round(r.top),
              ch: node.data[i]!,
            });
        }
      }
      // Row by row: a long line goes on under itself on a phone.
      letters.sort((a, b) => a.y - b.y || a.x - b.x);
      const box = row.getBoundingClientRect();
      return {
        kind: /removed|\br\b/.test(
          `${row.getAttribute("data-kind")} ${row.className}`,
        )
          ? "removed"
          : "added",
        shown: letters.map((l) => l.ch).join(""),
        left: Math.min(...letters.map((l) => l.x)) - box.left,
        right: box.right - Math.max(...letters.map((l) => l.end)),
      };
    }),
  );

function expectSeen(
  seen: Seen[],
  edits: Edit[],
  side: "left" | "right",
  wide: boolean,
) {
  expect(seen).toHaveLength(edits.length * 2);
  for (const [kind, at] of [
    ["removed", 0],
    ["added", 1],
  ] as const) {
    const rows = seen.filter((s) => s.kind === kind);
    edits.forEach((edit, i) => {
      expect(rows[i]!.shown).toContain(edit[2][at]);
      // The line stands at the side its words start from.
      const room = rows[i]!;
      const other = side === "left" ? "right" : "left";
      expect(room[side], `${room.shown} at the ${side}`).toBeLessThan(40);
      // On a phone a line can fill its row; on a desk none of these does.
      if (wide) expect(room[other], room.shown).toBeGreaterThan(200);
    });
  }
}

const LANGUAGES = [
  ["Arabic", ARABIC, "right"],
  ["Hebrew", HEBREW, "right"],
  ["English", ENGLISH, "left"],
] as const;

test.describe("the list and the download", () => {
  for (const [name, edits, side] of LANGUAGES)
    for (const width of [1280, 390])
      test(`${name} at ${width} px: numbers as they are read, each line at its side`, async ({
        page,
        context,
      }) => {
        test.setTimeout(120_000);
        await page.setViewportSize({ width, height: 900 });
        const pdf = (at: 0 | 1) =>
          side === "right" ? fromRight(edits, at, "words") : lettersApart(at);
        await compared(page, await pdf(0), await pdf(1));
        const rows = page.locator("tr[data-kind]");
        expectSeen(await seenIn(rows), edits, side, width > 1000);

        // What a screen reader is told of the first changed line.
        const [before, , [seen]] = edits[0]!;
        const bare = (s: string) => s.replace(/[\s"\\]/g, "");
        const number = side === "right" ? "36,000" : seen;
        const told = `Removed: ${before.replace(number, `[removed: ${number}]`)}`;
        expect(bare(await rows.first().ariaSnapshot())).toContain(bare(told));
        expect(await saidIn(page)).toContain(told);
        // A copy of the line, and the browser's Find, have its words alone.
        const copied = await rows.first().evaluate((row) => {
          const s = getSelection()!;
          s.removeAllRanges();
          s.selectAllChildren(row.lastElementChild!);
          const text = s.toString();
          s.removeAllRanges();
          return text.trim();
        });
        expect(copied).toBe(before);
        const found = (what: string) =>
          page.evaluate((text) => {
            getSelection()!.removeAllRanges();
            return (window as unknown as { find(s: string): boolean }).find(
              text,
            );
          }, what);
        expect(await found(before)).toBe(true);
        expect(await found("[removed: ")).toBe(false);
        await injectAxe(page);
        expect(await violations(page)).toEqual([]);

        const [download] = await Promise.all([
          page.waitForEvent("download"),
          page.getByRole("button", { name: /redline/i }).click(),
        ]);
        const dir = test.info().outputDir;
        mkdirSync(dir, { recursive: true });
        const file = path.join(dir, "redline.html");
        await download.saveAs(file);
        const saved = await context.newPage();
        await saved.setViewportSize({ width, height: 900 });
        await saved.goto(pathToFileURL(file).href);
        const lines = saved.locator(".l.r, .l.a");
        expectSeen(await seenIn(lines), edits, side, width > 1000);
        expect(await saidIn(saved)).toContain(told);
      });
});

/**
 * What Chromium itself hands to a screen reader. `ariaSnapshot` reads the
 * stylesheet, and was right while this was not: words that a stylesheet makes
 * are handed over in the order they are laid out, so an Arabic line came as
 * "] riyal removed: 36,000: rent [Removed".
 */
async function saidIn(page: Page): Promise<string[]> {
  const session = await page.context().newCDPSession(page);
  const { nodes } = (await session.send("Accessibility.getFullAXTree")) as {
    nodes: {
      ignored: boolean;
      role?: { value: string };
      name?: { value: string };
    }[];
  };
  return nodes
    .filter((n) => !n.ignored && n.role?.value === "StaticText")
    .map((n) => n.name?.value ?? "");
}

test.describe("a removed number under its line", () => {
  test.use({ deviceScaleFactor: 2 });

  test("its minus is still seen, in the list and the download", async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    const pdf = async (line: string) => {
      const doc = await PDFDocument.create();
      const font = await doc.embedFont(StandardFonts.Helvetica);
      doc.addPage().drawText(line, { x: 60, y: 700, size: 13, font });
      return doc.save();
    };
    await compared(
      page,
      await pdf("The balance is -1,250.00 USD"),
      await pdf("The balance is 1,250.00 USD"),
    );
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("button", { name: /redline/i }).click(),
    ]);
    const file = test.info().outputPath("redline.html");
    await download.saveAs(file);
    const saved = await context.newPage();
    await saved.goto(pathToFileURL(file).href);
    for (const at of [page, saved])
      for (const colorScheme of ["light", "dark"] as const) {
        await at.emulateMedia({ colorScheme });
        const mark = at.locator("del").first();
        await expect(mark).toHaveText("-1,250.00");
        await mark.scrollIntoViewIfNeeded();
        const box = (await mark.boundingBox())!;
        const shot = (await at.screenshot({ clip: box })).toString("base64");
        // How far the line is from the paper where a sign has no ink at that
        // height (the comma), and where the minus lies under it.
        const [minus, comma] = await page.evaluate(
          async ({ shot, spots }) => {
            const image = new Image();
            image.src = `data:image/png;base64,${shot}`;
            await image.decode();
            const canvas = document.createElement("canvas");
            [canvas.width, canvas.height] = [image.width, image.height];
            const ctx = canvas.getContext("2d")!;
            ctx.drawImage(image, 0, 0);
            const light = (x: number, y: number) => {
              const d = ctx.getImageData(x, y, 1, 1).data;
              return d[0]! + d[1]! + d[2]!;
            };
            return spots.map((share) => {
              const x = Math.round(image.width * share);
              const paper = light(x, 1);
              let most = 0;
              for (let y = 1; y < image.height * 0.65; y++)
                most = Math.max(most, Math.abs(light(x, y) - paper));
              return most;
            });
          },
          // Nine letters of one width: "-" is the first, "," the third.
          { shot, spots: [0.5 / 9, 2.5 / 9] },
        );
        const where = `${at === page ? "list" : "download"}, ${colorScheme}`;
        expect(comma, `the line, ${where}`).toBeGreaterThan(90);
        expect(minus! - comma!, `the minus, ${where}`).toBeGreaterThan(70);
      }
  });
});

async function violations(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const { axe } = window as unknown as {
      axe: {
        run(
          where: Element,
          how: object,
        ): Promise<{
          violations: { id: string; nodes: { target: string[] }[] }[];
        }>;
      };
    };
    const { violations: found } = await axe.run(
      document.querySelector("[data-tool-panel]")!,
      {
        runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
      },
    );
    return found.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join()}`);
  });
}

/**
 * One changed line on the first page: its box, and what is in it. `ring` is
 * how many pixels have the ring's blue; `ink`, how many are the page's ink;
 * `lost`, how many of those are not as dark as on the unmarked page;
 * `paper`, how many of the rest are tinted by a mark.
 */
interface LinePixels {
  width: number;
  ring: number;
  ink: number;
  lost: number;
  paper: number;
}

async function linePixels(page: Page, side: string): Promise<LinePixels[]> {
  const sheet = page.locator(
    `[data-compare-side="${side}"] [data-viewer-page="1"]`,
  );
  await expect(sheet).toHaveAttribute("data-viewer-page-status", "drawn");
  await expect(sheet.locator("mark").first()).toBeAttached();
  const marked = (await sheet.screenshot()).toString("base64");
  const hide = await page.addStyleTag({
    content: "[data-viewer-marks],.textLayer mark{visibility:hidden!important}",
  });
  const bare = (await sheet.screenshot()).toString("base64");
  await hide.evaluate((el) => (el as Element).remove());
  return sheet.evaluate(
    async (el, shots) => {
      const [a, b] = await Promise.all(
        shots.map(async (data) => {
          const image = new Image();
          image.src = `data:image/png;base64,${data}`;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = image.width;
          canvas.height = image.height;
          const at = canvas.getContext("2d")!;
          at.drawImage(image, 0, 0);
          return at.getImageData(0, 0, image.width, image.height);
        }),
      );
      const page = el.getBoundingClientRect();
      const lines: { x0: number; x1: number; y0: number; y1: number }[] = [];
      for (const mark of el.querySelectorAll("mark")) {
        const r = mark.getBoundingClientRect();
        if (r.width < 0.5) continue;
        const [x0, x1] = [r.left - page.left, r.right - page.left];
        const [y0, y1] = [r.top - page.top, r.bottom - page.top];
        const line = lines.find((l) => Math.abs(l.y0 - y0) < 6);
        if (!line) lines.push({ x0, x1, y0, y1 });
        else {
          line.x0 = Math.min(line.x0, x0);
          line.x1 = Math.max(line.x1, x1);
        }
      }
      const scale = a!.width / page.width;
      return lines.map((l) => {
        const out = { width: l.x1 - l.x0, ring: 0, ink: 0, lost: 0, paper: 0 };
        for (
          let y = Math.ceil((l.y0 + 1) * scale);
          y < Math.floor((l.y1 - 1) * scale);
          y++
        )
          for (
            let x = Math.ceil(l.x0 * scale);
            x < Math.floor(l.x1 * scale);
            x++
          ) {
            const i = (y * a!.width + x) * 4;
            const [r, g, blue] = a!.data.slice(i, i + 3);
            const was = b!.data[i]! + b!.data[i + 1]! + b!.data[i + 2]!;
            const is = r! + g! + blue!;
            // The ring is rgb(29 78 216); the edges of the letters have blue in
            // them too, and less of it.
            if (blue! > 200 && r! < 60 && g! < 110) out.ring += 1;
            if (was < 240) {
              out.ink += 1;
              if (is > was + 24) out.lost += 1;
            } else if (was > 740 && is < was - 20) out.paper += 1;
          }
        return out;
      });
    },
    [marked, bare],
  );
}

test.describe("the marks on the pages", () => {
  const FILES = [
    [
      "Arabic, letter by letter",
      () => [fromRight(ARABIC, 0, "letters"), fromRight(ARABIC, 1, "letters")],
    ],
    [
      "Hebrew, letter by letter",
      () => [fromRight(HEBREW, 0, "letters"), fromRight(HEBREW, 1, "letters")],
    ],
    ["English, letter by letter", () => [lettersApart(0), lettersApart(1)]],
  ] as const;
  for (const [name, files] of FILES)
    for (const scheme of ["light", "dark", "forced colours"] as const)
      test(`${name}: every word is as dark as before, and no ring is on it (${scheme})`, async ({
        page,
      }) => {
        test.setTimeout(120_000);
        await page.emulateMedia(
          scheme === "forced colours"
            ? { forcedColors: "active" }
            : { colorScheme: scheme },
        );
        await page.setViewportSize({ width: 1280, height: 1000 });
        const [a, b] = await Promise.all(files());
        await compared(page, a!, b!);
        await page
          .getByRole("button", { name: "Show changes on the pages" })
          .click();
        for (const side of ["left", "right"]) {
          const lines = await linePixels(page, side);
          expect(lines.length).toBeGreaterThanOrEqual(2);
          for (const line of lines) {
            // Health: there are words in the box, and a mark on them.
            expect(line.width).toBeGreaterThan(40);
            expect(line.ink).toBeGreaterThan(20);
            expect(line.paper).toBeGreaterThan(20);
            expect(line.ring, "pixels of the ring on the words").toBe(0);
            expect(line.lost, "ink that a mark made lighter").toBe(0);
          }
        }
        // axe reckons with the colours that forced colours take away.
        if (scheme !== "forced colours") {
          await injectAxe(page);
          expect(await violations(page)).toEqual([]);
        }

        // Control: the marks as they drew themselves until 2026-12-28.
        await page.addStyleTag({
          content:
            ".textLayer mark{background:rgb(220 38 38 / .28)!important;outline:3px solid #1d4ed8!important;outline-offset:1px}",
        });
        const [old] = await linePixels(page, "left");
        expect(old!.ring).toBeGreaterThan(100);
        expect(old!.lost).toBeGreaterThan(20);
      });

  test("Search in PDF Viewer: one box round a word that is drawn letter by letter", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.goto("/tools/pdf-viewer");
    const input = fileInput(page);
    await waitForHydration(input);
    await input.setInputFiles({
      name: "letters.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from(await lettersApart(0)),
    });
    const sheet = page.locator('[data-viewer-page="1"]');
    await expect(sheet).toHaveAttribute("data-viewer-page-status", "drawn", {
      timeout: 30_000,
    });
    await page.getByRole("button", { name: "Search", exact: true }).click();
    const field = page.getByRole("searchbox").last();
    await field.fill("yearly");
    await field.press("Enter");
    await expect(sheet.locator('mark[data-viewer-hit="active"]')).toHaveCount(
      6,
    );
    const box = sheet.locator("[data-mark-box]");
    await expect(box).toHaveCount(1);
    await expect(sheet.locator("[data-mark-ring]")).toHaveCount(1);
    // It is round the word: from its first letter to its last.
    const places = await sheet.evaluate((el) => {
      const round = el.querySelector("[data-mark-box]")!;
      const all = [...el.querySelectorAll("mark")].map((m) =>
        m.getBoundingClientRect(),
      );
      const r = round.getBoundingClientRect();
      return {
        left: Math.min(...all.map((m) => m.left)) - r.left,
        right: r.right - Math.max(...all.map((m) => m.right)),
      };
    });
    for (const room of [places.left, places.right]) {
      expect(room).toBeGreaterThanOrEqual(-0.5);
      expect(room).toBeLessThan(3);
    }
  });
});

test.describe("on a phone, where the letters of a page are small", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 });

  test("the line of an added word is under it, and only a removed word has one through it", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const [a, b] = await Promise.all([
      fromRight(HEBREW, 0, "words"),
      fromRight(HEBREW, 1, "words"),
    ]);
    await compared(page, a, b);
    await page
      .getByRole("button", { name: "Show changes on the pages" })
      .click();
    // The ring is as dark as a line, and is not what is looked for.
    await page.addStyleTag({
      content: "[data-mark-ring]{outline:0!important}",
    });
    // How much of the letters' ink stands above the line.
    for (const [side, kind, from, to] of [
      ["left", "removed", 0.35, 0.75],
      ["right", "added", 0.9, 1],
    ] as const) {
      await page.locator(`[data-compare-show="${side}"]`).click();
      const box = page
        .locator(
          `[data-compare-side="${side}"] [data-viewer-page="1"] [data-mark-box="${kind}"]`,
        )
        .first();
      await expect(box).toBeVisible();
      await box.scrollIntoViewIfNeeded();
      const { x, y, width, height } = (await box.boundingBox())!;
      // Small enough that a line of 2 px is a third of the letters.
      expect(height).toBeLessThan(8);
      const clip = { x, y: y - 3, width, height: height + 6 };
      const marked = (await page.screenshot({ clip })).toString("base64");
      const hide = await page.addStyleTag({
        content: "[data-viewer-marks]{visibility:hidden}",
      });
      const bare = (await page.screenshot({ clip })).toString("base64");
      await hide.evaluate((el) => (el as Element).remove());
      const seen = await page.evaluate(
        async (shots) => {
          const [on, off] = await Promise.all(
            shots.map(async (data) => {
              const image = new Image();
              image.src = `data:image/png;base64,${data}`;
              await image.decode();
              const canvas = document.createElement("canvas");
              [canvas.width, canvas.height] = [image.width, image.height];
              const at = canvas.getContext("2d")!;
              at.drawImage(image, 0, 0);
              return at.getImageData(0, 0, image.width, image.height);
            }),
          );
          const { width, height } = on!;
          const light = (of: ImageData, x: number, y: number) => {
            const i = (y * width + x) * 4;
            return of.data[i]! + of.data[i + 1]! + of.data[i + 2]!;
          };
          // The first row the line fills from side to side.
          let line = 0;
          const fills = (y: number) => {
            for (let x = 4; x < width - 4; x++)
              if (light(on!, x, y) > 400) return false;
            return true;
          };
          while (line < height && !fills(line)) line++;
          let [ink, above] = [0, 0];
          for (let y = 0; y < height; y++)
            for (let x = 0; x < width; x++)
              if (light(off!, x, y) < 300) {
                ink += 1;
                if (y < line) above += 1;
              }
          return { line, height, ink, above: above / ink };
        },
        [marked, bare],
      );
      expect(seen.line, `${kind}: the line is there`).toBeLessThan(seen.height);
      expect(seen.ink).toBeGreaterThan(50);
      expect(seen.above, `${kind}: ink above its line`).toBeGreaterThan(from);
      expect(seen.above, kind).toBeLessThanOrEqual(to);
    }
  });
});
