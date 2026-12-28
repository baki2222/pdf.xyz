// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LineMate, TextEditObject } from "@/lib/pdf/editor/model";
import { INITIAL_STATE, type EditorState } from "./editor-state";
import type { TextKit } from "./measure";
import { ObjectShape } from "./object-svg";
import {
  commonColour,
  LinesUnder,
  OverNotice,
  OverWarning,
  usePushedLines,
} from "./pushed-lines";

/**
 * What the visitor sees of a line that got longer (editing-4, 2026-12-28): the
 * words after it move while it is typed, and where they cannot, it is said in
 * three places before Apply. Where they go is `line-push.test.ts`'s business.
 */

afterEach(cleanup);

const frame = {
  box: { x: 0, y: 0, width: 400, height: 800 },
  rotation: 0 as const,
  width: 400,
  height: 800,
};
/** Every letter is half its size wide: 5 points here. */
const kit = {
  request: () => {},
  family: () => "x",
  faceWidth: (_: unknown, s: string, size: number) => s.length * size * 0.5,
} as unknown as TextKit;

const mate = (str: string, from: number): LineMate => ({
  transform: [10, 0, 0, 10, 50 + from, 700],
  width: str.length * 5,
  str,
  from,
  to: from + str.length * 5,
  size: 10,
  font: "times",
  bold: false,
  italic: false,
  color: "#112233",
  opacity: 1,
});

const edit = (text: string, id = "e"): TextEditObject => ({
  id,
  kind: "textedit",
  page: 0,
  x: 50,
  y: 90,
  width: 20,
  height: 12,
  run: { transform: [10, 0, 0, 10, 50, 700], width: 20 },
  original: "Lane",
  text,
  size: 10,
  color: "#000000",
  font: "helvetica",
  bold: true,
  italic: false,
  ownChars: "",
  setting: { size: 10, letter: 0, word: 0, space: 5, widths: [] },
  line: {
    own: [0, 20],
    first: 0,
    after: [mate("shall", 25), mate("pay", 55)],
    room: 200,
    edge: 350,
    words: false,
  },
  fontName: "Aptos",
  baseX: 50,
  baseY: 100,
  angle: 0,
});

function Page({
  state,
  onShow = () => {},
}: {
  state: EditorState;
  onShow?: (e: TextEditObject) => void;
}) {
  const pushed = usePushedLines(state, kit, [frame]);
  const base = state.editing?.base as TextEditObject | undefined;
  return (
    <>
      <svg>
        <LinesUnder
          lines={[...state.objects, ...(base ? [base] : [])]}
          pushed={pushed.on(0)}
          kit={kit}
        />
      </svg>
      <OverWarning over={pushed.over("e")} />
      <OverNotice all={pushed.all} onShow={onShow} />
    </>
  );
}

const words = () =>
  [...document.querySelectorAll("[data-moved-words]")].map((t) => [
    t.textContent,
    Number(t.getAttribute("x")),
  ]);

describe("the rest of an edited line, on screen", () => {
  it("moves with the words, and its old place is covered", () => {
    const state = { ...INITIAL_STATE, objects: [edit("Lane Holdings")] };
    render(<Page state={state} />);
    // 13 letters of 5 points, and the 5 points that were between them.
    expect(words()).toEqual([
      ["shall", 50 + 70],
      ["pay", 50 + 100],
    ]);
    expect(document.querySelectorAll("[data-cover]")).toHaveLength(3);
    expect(document.querySelector("[data-lines-over]")).toBeNull();
    expect(document.querySelector("[data-line-warning]")).toBeNull();
  });

  it("a cover has the colour that most of its place has: letters are fewer", () => {
    const [ink, band] = [
      [255, 255, 255, 255],
      [25, 51, 128, 255],
    ];
    expect(commonColour([ink, band, band, ink, band].flat() as number[])).toBe(
      "rgb(25, 51, 128)",
    );
    expect(commonColour([])).toBe("#ffffff");
  });

  it("the new words are as wide as the file has them, in a look-alike font too", () => {
    // Narrow letters of the file's own font, drawn in a wide Noto font, ran
    // over the words that had been moved out of their way.
    const own = {
      ...edit("Lane"),
      ownChars: "Lane",
      setting: { ...edit("").setting!, widths: [2, 3, 2, 3] },
    };
    const drawn = (obj: TextEditObject) =>
      render(
        <svg>
          <ObjectShape obj={obj} kit={kit} />
        </svg>,
      ).container.querySelector("text")!;
    expect(drawn(own).getAttribute("textLength")).toBe("10");
    expect(drawn({ ...own, setting: null }).hasAttribute("textLength")).toBe(
      false,
    );
  });

  it("moves while it is being typed", () => {
    const base = edit("Lane");
    const state = (text: string): EditorState => ({
      ...INITIAL_STATE,
      editing: { id: "e", isNew: true, text, base },
    });
    const { rerender } = render(<Page state={state("Lane")} />);
    expect(words()).toEqual([]);
    rerender(<Page state={state("Lane Ltd")} />);
    expect(words()[0]).toEqual(["shall", 50 + 45]);
  });

  it("with no room, nothing moves, and it says so until it is shorter", () => {
    const onShow = vi.fn();
    const long = { ...INITIAL_STATE, objects: [edit("Lane ".repeat(9))] };
    const { rerender } = render(<Page state={long} onShow={onShow} />);
    expect(words()).toEqual([]);
    expect(document.querySelector("[data-line-warning]")?.textContent).toMatch(
      /over the words after it/,
    );
    const notice = screen.getByRole("status");
    expect(notice.textContent).toMatch(/1 edited line runs over the words/);
    fireEvent.click(screen.getByRole("button", { name: "Show it" }));
    expect(onShow).toHaveBeenCalledWith(expect.objectContaining({ id: "e" }));
    rerender(<Page state={{ ...long, objects: [edit("Lane 2")] }} />);
    expect(notice.textContent).toBe("");
  });

  it("a redaction box on the way is named, with what Apply does", () => {
    const box = {
      id: "r",
      kind: "redact",
      page: 0,
      x: 60,
      y: 90,
      width: 30,
      height: 12,
      fill: "black",
    } as const;
    const state = { ...INITIAL_STATE, objects: [edit("Lane Ltd"), box] };
    render(<Page state={state} />);
    expect(document.querySelector("[data-line-warning]")?.textContent).toMatch(
      /under a redaction box/,
    );
    expect(screen.getByRole("status").textContent).toMatch(/Apply is refused/);
  });
});
