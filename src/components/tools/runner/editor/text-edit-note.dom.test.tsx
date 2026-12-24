// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportEditedPdf, readExportFrames } from "@/lib/pdf/editor-export";
import { openRunStyles } from "@/lib/pdf/editor/run-styles";
import { placeRuns, textEditFromRun } from "@/lib/pdf/editor/runs";
import { UNSUPPORTED_SCRIPTS } from "@/lib/pdf/font-packs";
import { useNodeFontSource } from "@/tests/unicode-fonts";
import { useTextKit } from "./measure";
import { textEditNote } from "./text-edit-note";

/**
 * The note over a retyped line and the export, asked about the same words.
 * Until 2026-12-24 the note said "Font substituted: Noto Sans" for Arabic,
 * Tamil, an emoji or two alphabets in one line, and Apply then refused them.
 */

let restore: () => void;
beforeAll(() => {
  restore = useNodeFontSource();
});
afterAll(() => restore());

/** One letter of each script the product says it cannot draw. */
const letters = UNSUPPORTED_SCRIPTS.map(({ name, ranges }) => {
  for (const [from, to] of ranges)
    for (let cp = from; cp <= to; cp++) {
      const ch = String.fromCodePoint(cp);
      if (
        name === "emoji"
          ? /\p{Emoji_Presentation}/u.test(ch)
          : /\p{L}/u.test(ch)
      )
        return [name, ch] as const;
    }
  throw new Error(`no letter for ${name}`);
});

const CASES: [name: string, text: string, refused: boolean][] = [
  ...letters.map(([name, ch]): [string, string, boolean] => [name, ch, true]),
  ["Tifinagh, which no list names", "\u2d30\u2d31", true],
  ["Bengali and Chinese", "নাম 名字", true],
  ["half an emoji", String.fromCharCode(0xd83d), true],
  ["Bengali", "নাম", false],
  ["Hindi", "नाम", false],
  ["Chinese", "名字", false],
  ["Greek", "όνομα", false],
  ["Cyrillic", "имя", false],
  ["French", "élève", false],
];

describe("the note over a retyped line", () => {
  it("says what the export will do, for every script", async () => {
    const doc = await PDFDocument.create();
    const helvetica = await doc.embedFont(StandardFonts.Helvetica);
    doc
      .addPage([300, 200])
      .drawText("Name", { x: 20, y: 100, size: 14, font: helvetica });
    const bytes = await doc.save();
    const [run] = placeRuns(
      0,
      [
        {
          str: "Name",
          transform: [14, 0, 0, 14, 20, 100],
          width: helvetica.widthOfTextAtSize("Name", 14),
        },
      ],
      (await readExportFrames(bytes))[0]!,
    );
    const style = (await openRunStyles(bytes)).style(0, run!);
    const { result } = renderHook(() => useTextKit());
    await waitFor(() => expect(result.current).not.toBeNull(), {
      timeout: 10_000,
    });
    const said: string[] = [];
    const done: string[] = [];
    for (const [name, text] of CASES) {
      act(() => result.current!.request(text));
      await waitFor(
        () => expect(result.current!.refusal(text)).not.toBeUndefined(),
        { timeout: 10_000 },
      );
      const note = textEditNote(style, text, result.current!.refusal(text));
      said.push(`${name}: ${note.kind === "refused" ? "refused" : "written"}`);
      if (letters.some(([script]) => script === name))
        expect(note.tag).toBe(`Can't be written: ${name}`);
      const edit = textEditFromRun("e", run!, style, text);
      done.push(
        await exportEditedPdf(bytes, [edit]).then(
          () => `${name}: written`,
          () => `${name}: refused`,
        ),
      );
    }
    expect(said).toEqual(done);
    expect(done).toEqual(
      CASES.map(([name, , no]) => `${name}: ${no ? "refused" : "written"}`),
    );
  }, 60_000);

  it.each([
    ["Łódź 中文", "Latin and Chinese in one line"],
    ["নাম, 2 名字", "Bengali and Chinese in one line"],
    ["имя ছবি", "Cyrillic and Bengali in one line"],
    ["हिन्दी 한국", "Devanagari and Korean in one line"],
    ["Name 中文 নাম", "Chinese and Bengali in one line"],
    ["নাম →", "Bengali and → in one line"],
    ["২০২৪年", "Bengali and Chinese in one line"],
    ["price ৳৫০০ 元", "Bengali and Chinese in one line"],
    ["१२ বাংলা", "Devanagari and Bengali in one line"],
  ])("%s: names the alphabets that were typed", async (text, says) => {
    const { result } = renderHook(() => useTextKit());
    await waitFor(() => expect(result.current).not.toBeNull(), {
      timeout: 10_000,
    });
    act(() => result.current!.request(text));
    await waitFor(() => expect(result.current!.refusal(text)).toBe(says), {
      timeout: 10_000,
    });
  });

  it("names no font while it does not know", () => {
    const style = {
      font: "helvetica",
      bold: false,
      italic: false,
      ownChars: "abc",
      fontName: "Aptos",
    } as const;
    expect(textEditNote(style, "名", undefined).tag).toBe(
      "Looking for a font…",
    );
    expect(textEditNote(style, "cab", null).tag).toBe("Own font: Aptos");
    expect(textEditNote(style, "xyz", null).tag).toBe(
      "Font substituted: Helvetica",
    );
    expect(textEditNote(style, " ", null).kind).toBe("deleted");
  });
});
