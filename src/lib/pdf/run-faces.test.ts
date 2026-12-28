// @vitest-environment node
/**
 * One character no font here draws no longer stops Text to PDF or Markdown to
 * PDF (2026-12-28). Until then "Hi! 😀" ended in "These characters are in a
 * script it cannot draw yet", and Chinese beside Bengali in "This text mixes".
 * The rest is drawn, an empty box stands where the character was, and the
 * caller is told which and how many.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PDFDocument } from "pdf-lib";
import {
  contentStreamText,
  embeddedFaces,
  useNodeFontSource,
} from "@/tests/unicode-fonts";
import { loadCoverage, packCovers } from "./font-coverage";
import { FONT_PACKS } from "./font-packs";
import { markdownToPdf } from "./markdown-to-pdf";
import { readNotoTtf } from "./noto-source";
import { undrawnNote } from "./run-faces";
import { textToPdf, textsToPdf } from "./text-to-pdf";
import { resetFontCache, setFontByteSource } from "./unicode-font";

const ch = (...cps: number[]) => String.fromCodePoint(...cps);
const GRIN = ch(0x1f600);
const THUMB = ch(0x1f44d);
const ROCKET = ch(0x1f680);
const HEART = ch(0x2764, 0xfe0f);
const CODER = ch(0x1f469, 0x1f3fd, 0x200d, 0x1f4bb);
const FLAG = ch(0x1f1e7, 0x1f1e9);
const KEYCAP = ch(0x31, 0xfe0f, 0x20e3);
const SUN = ch(0x2600, 0xfe0f);

let restore: () => void;
beforeEach(() => {
  restore = useNodeFontSource();
});
afterEach(() => restore());

/** The text the built-in faces draw, and how many boxes stand beside it. */
async function read(bytes: Uint8Array) {
  const content = contentStreamText(await PDFDocument.load(bytes));
  const winAnsi = new TextDecoder("windows-1252");
  const text = [...content.matchAll(/<([0-9A-Fa-f]*)>\s*Tj/g)]
    .map((m) => winAnsi.decode(Buffer.from(m[1]!, "hex")))
    .join("|");
  // A box is stroked and not filled; nothing else these tools draw is.
  const boxes = [...content.matchAll(/0 0 m\s+0 [\d.]+ l[^S]*?\bh\s+S\b/g)];
  return { text, boxes: boxes.length };
}

type Tool = (text: string, onNote: (s: string) => void) => Promise<Uint8Array>;
const TOOLS: [string, Tool][] = [
  ["Text to PDF", (t, onNote) => textToPdf(t, { title: "chat", onNote })],
  [
    "Markdown to PDF",
    (t, onNote) => markdownToPdf(t, { title: "chat", onNote }),
  ],
];

describe.each(TOOLS)("%s: a character nobody draws", (_name, tool) => {
  const run = async (text: string) => {
    const notes: string[] = [];
    const bytes = await tool(text, (s) => notes.push(s));
    return { ...(await read(bytes)), notes, bytes };
  };

  it("leaves a box, keeps the rest, and says which", async () => {
    const out = await run(`Hi! ${GRIN} See you at 5`);
    expect(out.text).toContain("Hi!");
    expect(out.text).toContain("See you at 5");
    expect(out.boxes).toBe(1);
    expect(out.notes).toHaveLength(1);
    expect(out.notes[0]).toMatch(/^1 character has no shape/);
    expect(out.notes[0]).toContain(GRIN);
  });

  it("CONTROL: a text with none has no box and no note", async () => {
    const out = await run("Hi! See you at 5");
    expect(out.boxes).toBe(0);
    expect(out.notes).toEqual([]);
  });

  it("counts them, one for an emoji made of parts", async () => {
    const out = await run(
      `${ROCKET} go ${ROCKET} ${HEART} ${CODER} ${FLAG} ${THUMB}`,
    );
    expect(out.boxes).toBe(6);
    expect(out.notes[0]).toMatch(/^6 characters have no shape/);
    expect(out.notes[0]).toContain(`${ROCKET} (2)`);
    for (const one of [HEART, CODER, FLAG, THUMB])
      expect(out.notes[0]).toContain(one);
  });

  it("keeps the digit of a keycap", async () => {
    const out = await run(`${KEYCAP} first`);
    expect(out.text).toContain("1");
    expect(out.boxes).toBe(1);
  });

  it("names a script it has no font for, rather than its letters", async () => {
    const out = await run("Salam: سلام done");
    expect(out.text).toContain("done");
    expect(out.boxes).toBe(4);
    expect(out.notes[0]).toContain("Arabic letters (4)");
  });

  it("draws a sign a font has, without its picture selector", async () => {
    const out = await run(`${SUN} sunny`);
    expect(out.boxes).toBe(0);
    expect(out.notes).toEqual([]);
    const faces = await embeddedFaces(out.bytes);
    expect(faces.some((f) => f.characters.includes(ch(0x2600)))).toBe(true);
  }, 30_000);

  it("draws two scripts no one face has, each in its own", async () => {
    const out = await run("机密 and বাংলা");
    expect(out.boxes).toBe(0);
    expect(out.notes).toEqual([]);
    const faces = await embeddedFaces(out.bytes);
    expect(faces.some((f) => f.characters.includes("机"))).toBe(true);
    expect(faces.some((f) => f.characters.includes("ব"))).toBe(true);
    for (const face of faces) expect(face.blankCharacters).toEqual([]);
  }, 60_000);

  it("a broken half of a character is a box too, named by its code", async () => {
    const out = await run(`ok ${String.fromCharCode(0xd83d)} ok`);
    expect(out.boxes).toBe(1);
    expect(out.notes[0]).toContain("U+D83D");
  });

  it("an invisible joiner is left out, and is no loss to report", async () => {
    const out = await run(`one${ch(0x200b)}two`);
    expect(out.text).toContain("one");
    expect(out.text).toContain("two");
    expect(out.boxes).toBe(0);
    expect(out.notes).toEqual([]);
  });
});

describe("Text to PDF", () => {
  it("fetches no font for an emoji beside plain English", async () => {
    const asked: string[] = [];
    const previous = setFontByteSource(async (pack) => {
      asked.push(pack.id);
      return readNotoTtf(pack);
    });
    resetFontCache();
    try {
      await textToPdf(`Hi ${GRIN}`, { title: "chat" });
      expect(asked).toEqual([]);
      // Positive control: the same probe sees a font that is needed.
      await textToPdf(`Hi ${GRIN} Łódź`, { title: "chat" });
      expect(asked).toEqual(["mono"]);
    } finally {
      setFontByteSource(previous);
      resetFontCache();
    }
  });

  it("counts a heading once, however many pages it stands on", async () => {
    const notes: string[] = [];
    const bytes = await textToPdf("line\n".repeat(200), {
      title: `Plan ${ROCKET}`,
      onNote: (s) => notes.push(s),
    });
    expect((await read(bytes)).boxes).toBeGreaterThan(1);
    expect(notes).toEqual([undrawnNote(new Map([[ROCKET, 1]]))]);
  });

  it("adds up the files of a combined PDF in one note", async () => {
    const notes: string[] = [];
    await textsToPdf(
      [
        { text: `a ${GRIN}`, title: "one" },
        { text: "plain", title: "two" },
        { text: `b ${GRIN} ${THUMB}`, title: "three" },
      ],
      { onNote: (s) => notes.push(s) },
    );
    expect(notes).toEqual([
      undrawnNote(
        new Map([
          [GRIN, 2],
          [THUMB, 1],
        ]),
      ),
    ]);
  });

  it("a box is as wide as a letter of Courier, so columns stay put", async () => {
    const x = async (first: string) => {
      const bytes = await textToPdf(`${first} b`, {
        title: "t",
        showTitle: false,
      });
      const content = contentStreamText(await PDFDocument.load(bytes));
      const at = [...content.matchAll(/([\d.]+) [\d.]+ Tm\s+<(?:20)?62>/g)];
      expect(at).toHaveLength(1);
      return Number(at[0]![1]);
    };
    // The run after the box begins with the space, one letter further left.
    expect(await x(GRIN)).toBeGreaterThan(54);
    expect(await x(GRIN)).toBeCloseTo(54 + 0.6 * 11, 1);
  });
});

describe("the note", () => {
  it("names eight at most and counts the rest", () => {
    const many = new Map(
      Array.from({ length: 12 }, (_, i) => [ch(0x1f600 + i), 1] as const),
    );
    const note = undrawnNote(many)!;
    expect(note).toMatch(/^12 characters /);
    expect(note).toMatch(/ and 4 more\.$/);
    expect(undrawnNote(new Map())).toBeNull();
  });

  it("health: no face here draws the characters these tests stand on", async () => {
    const coverage = await loadCoverage();
    const faces = (text: string) =>
      FONT_PACKS.filter((p) => packCovers(coverage, p, text.codePointAt(0)!));
    for (const none of [GRIN, THUMB, ROCKET, HEART])
      expect(faces(none)).toEqual([]);
    expect(faces(SUN).length).toBeGreaterThan(0);
  });
});
