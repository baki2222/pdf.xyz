import {
  ownFontCovers,
  substituteLabel,
  type RunStyle,
} from "@/lib/pdf/editor/runs";

/** What a retyped line will be written in, as the editor says it. */
export interface TextEditNote {
  kind: "deleted" | "own" | "substituted" | "refused" | "asking";
  /** Over the line while it is typed. */
  tag: string;
  /** In the panel, for the selected edit. */
  panel: string;
}

/**
 * The note for `text`, typed over a line of the page. `refused` is what no
 * shipped face can write in it ("Arabic"), `null` when one can, and
 * `undefined` while that is being looked up. The export asks the same question
 * (`./text-edit-note.dom.test.tsx` holds the two together): until 2026-12-24 the
 * note named a font for every script, and Apply then refused the line.
 */
export function textEditNote(
  style: Pick<RunStyle, "font" | "bold" | "italic" | "ownChars" | "fontName">,
  text: string,
  refused: string | null | undefined,
): TextEditNote {
  if (!text.trim())
    return { kind: "deleted", tag: "The text will be deleted", panel: "" };
  if (ownFontCovers(style.ownChars, text))
    return {
      kind: "own",
      tag: `Own font: ${style.fontName}`,
      panel: `Written in the text's own font (${style.fontName}).`,
    };
  if (refused === undefined)
    return {
      kind: "asking",
      tag: "Looking for a font…",
      panel: "Looking for a font that can write this.",
    };
  if (refused !== null)
    return {
      kind: "refused",
      tag: `Can't be written: ${refused}`,
      panel: `This line can't be written: ${refused}. Apply will be refused until you change it.`,
    };
  const tag = `Font substituted: ${substituteLabel(style, text)}`;
  return {
    kind: "substituted",
    tag,
    panel: `${tag}. The text's own font (${style.fontName}) can't write everything you typed.`,
  };
}
