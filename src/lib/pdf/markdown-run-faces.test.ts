// @vitest-environment node
/**
 * Bold, italic and code keep their faces beside a character those faces lack
 * (2026-12-28). Until then one arrow or one Polish letter anywhere set the
 * whole of a Markdown PDF in one regular face, and nothing said so. The face
 * is chosen word by word now, and a word that asked for bold or italic and
 * has letters only a regular face here draws is named on the result.
 */
import { inflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { useNodeFontSource } from "@/tests/unicode-fonts";
import { markdownToPdf } from "./markdown-to-pdf";
import { readNotoTtf } from "./noto-source";
import { resetFontCache, setFontByteSource } from "./unicode-font";

let restore: () => void;
beforeEach(() => {
  restore = useNodeFontSource();
});
afterEach(() => restore());

/** What each built-in face draws, and the names of the embedded faces. */
async function read(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  const drawn: Record<string, string> = {};
  const embedded = new Set<string>();
  const winAnsi = new TextDecoder("windows-1252");
  for (const page of doc.getPages()) {
    const fonts = page.node.Resources()!.lookup(PDFName.of("Font"), PDFDict);
    const nameOf = (key: string) =>
      String(
        fonts.lookup(PDFName.of(key), PDFDict).lookup(PDFName.of("BaseFont")),
      ).slice(1);
    const streams = page.node.normalizedEntries().Contents!.asArray();
    let face = "";
    for (const ref of streams) {
      const stream = doc.context.lookup(ref);
      if (!(stream instanceof PDFRawStream)) continue;
      let content = Buffer.from(stream.contents).toString("latin1");
      try {
        content = inflateSync(stream.contents).toString("latin1");
      } catch {
        // Not compressed.
      }
      for (const [, key, hex] of content.matchAll(
        /\/([^\s/]+)\s+[\d.]+\s+Tf|<([0-9A-Fa-f]*)>\s*Tj/g,
      )) {
        if (key) face = nameOf(key);
        else if (/^(?:Helvetica|Courier)/.test(face))
          drawn[face] =
            `${drawn[face] ?? ""}|${winAnsi.decode(Buffer.from(hex!, "hex"))}`;
        else embedded.add(face.replace(/-\d+$/, ""));
      }
    }
  }
  return { drawn, embedded: [...embedded].sort() };
}

async function run(markdown: string) {
  const notes: string[] = [];
  const bytes = await markdownToPdf(markdown, {
    title: "plan",
    onNote: (note) => notes.push(note),
  });
  return { ...(await read(bytes)), notes };
}

const STYLED =
  "# Head line\n\nPlain **heavy** and *slanted* and ***both*** and `mono` end.\n\n> quoted";

describe.each([
  ["an arrow", "go → there"],
  ["a Polish word", "to Łódź"],
  ["a Bengali word", "to ঢাকা"],
  ["a tick no Latin face has", "done ✓"],
])("beside %s", (_name, extra) => {
  it("bold, italic, both and code keep their own faces", async () => {
    const { drawn, notes } = await run(`${STYLED}\n\n${extra}`);
    expect(drawn["Helvetica-Bold"]).toContain("Head line");
    expect(drawn["Helvetica-Bold"]).toContain("heavy");
    expect(drawn["Helvetica-Oblique"]).toContain("slanted");
    expect(drawn["Helvetica-Oblique"]).toContain("quoted");
    expect(drawn["Helvetica-BoldOblique"]).toContain("both");
    // Nothing bold or italic was lost, so nothing is said.
    expect(notes).toEqual([]);
  }, 60_000);
});

describe("code beside another script", () => {
  it("stays monospaced beside Bengali, in the built-in face", async () => {
    const { drawn } = await run("`code()` ঢাকা");
    expect(drawn.Courier).toContain("code()");
  });

  it("stays in one monospaced face where that face has it all", async () => {
    const { embedded, drawn } = await run("```\na → b\nplain\n```");
    expect(embedded).toEqual(["GeistMono-Regular"]);
    expect(drawn.Courier ?? "").not.toContain("plain");
  });
});

describe("a bold or italic word with letters only a regular face has", () => {
  it("is named, and its neighbours stay bold", async () => {
    const { drawn, notes } = await run(
      "**Łódź, and more** then *Kraków* and *Gdańsk*",
    );
    expect(drawn["Helvetica-Bold"]).toContain("and more");
    // ó is a letter the built-in faces have.
    expect(drawn["Helvetica-Oblique"]).toContain("Kraków");
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(/^2 different words print without their bold/);
    expect(notes[0]).toContain("Łódź, Gdańsk");
    expect(notes[0]).not.toContain("Kraków");
  });

  it("is counted once however often it stands there, and a heading counts", async () => {
    const { notes } = await run("# ঢাকা\n\n**ঢাকা** and **ঢাকা**");
    expect(notes).toEqual([
      "1 word prints without its bold or italic, because our fonts have only regular letters for it: ঢাকা.",
    ]);
  });

  it("CONTROL: the same word in plain text is not named", async () => {
    expect((await run("Łódź and **more**")).notes).toEqual([]);
  });

  it("the file's name in the small header is not named: nobody made it bold", async () => {
    const notes: string[] = [];
    await markdownToPdf("**more**", {
      title: "Łódź",
      onNote: (note) => notes.push(note),
    });
    expect(notes).toEqual([]);
  });

  it("a bold sign between letters leaves the letters bold", async () => {
    const { drawn, notes } = await run("**left→right**");
    expect(drawn["Helvetica-Bold"]).toContain("left");
    expect(drawn["Helvetica-Bold"]).toContain("right");
    expect(notes).toEqual([]);
  });
});

it("an arrow in English fetches the small monospace face and no other", async () => {
  const asked: string[] = [];
  const previous = setFontByteSource(async (pack) => {
    asked.push(pack.id);
    return readNotoTtf(pack);
  });
  resetFontCache();
  try {
    await markdownToPdf("**Plan** a → b `x`", { title: "plan" });
  } finally {
    setFontByteSource(previous);
    resetFontCache();
  }
  expect([...new Set(asked)]).toEqual(["mono"]);
});
