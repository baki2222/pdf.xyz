// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RetypedParagraph } from "@/lib/pdf/editor/model";
import type { TextKit } from "./measure";
import { ObjectShape } from "./object-svg";
import { LinesUnder } from "./pushed-lines";
import {
  ParagraphBox,
  ParagraphOutlineBox,
  ParagraphWords,
  TextUnitChoice,
  paragraphNote,
  type RetypedText,
  type TextUnit,
} from "./paragraph-editor";

/** The parts of the Paragraph choice, without a page behind them. */

const obj = (
  text: string,
  more: Partial<RetypedParagraph> = {},
): RetypedText => ({
  id: "p",
  kind: "textedit",
  page: 0,
  x: 0,
  y: 0,
  width: 100,
  height: 36,
  run: { transform: [10, 0, 0, 10, 20, 300], width: 100 },
  original: "One two three four",
  text,
  size: 10,
  color: "#000000",
  font: "helvetica",
  bold: false,
  italic: false,
  ownChars: "",
  fontName: "Aptos",
  baseX: 20,
  baseY: 200,
  angle: 0,
  paragraph: {
    runs: [],
    lines: [
      { text: "One two", width: 60, down: 0 },
      { text: "three six", width: 70, down: 12 },
      { text: "", width: 0, down: 24 },
      { text: "four", width: 30, down: 36 },
    ],
    face: { kind: "own", label: "Aptos" },
    kept: 1,
    gone: [{ width: 65, down: 12 }],
    width: 100,
    leading: 12,
    warning: null,
    opacity: 1,
    ...more,
  },
});

afterEach(cleanup);

const kit = { family: () => "Noto" } as unknown as TextKit;

describe("Line or Paragraph", () => {
  function Choice({
    count = null,
    ...more
  }: {
    count?: number | null;
    failed?: boolean;
    empty?: boolean;
  }) {
    const [unit, setUnit] = useState<TextUnit>("line");
    return (
      <TextUnitChoice unit={unit} onUnit={setUnit} count={count} {...more} />
    );
  }

  it("is one stop for the keyboard, and the arrows choose", () => {
    const outside = vi.fn();
    render(
      <div onKeyDown={outside}>
        <Choice />
      </div>,
    );
    const [line, paragraph] = screen.getAllByRole("radio");
    expect(line!.getAttribute("aria-checked")).toBe("true");
    expect([line!.tabIndex, paragraph!.tabIndex]).toEqual([0, -1]);
    line!.focus();
    fireEvent.keyDown(line!, { key: "ArrowRight" });
    expect(document.activeElement).toBe(paragraph);
    expect(paragraph!.getAttribute("aria-checked")).toBe("true");
    expect([line!.tabIndex, paragraph!.tabIndex]).toEqual([-1, 0]);
    // The editor's own arrows would move what is selected on the page.
    expect(outside).not.toHaveBeenCalled();
    fireEvent.keyDown(paragraph!, { key: "Tab" });
    expect(outside).toHaveBeenCalledTimes(1);
  });

  it("says what there is to click", () => {
    const { rerender } = render(<Choice />);
    fireEvent.click(screen.getByRole("radio", { name: "Paragraph" }));
    expect(screen.getByRole("status").textContent).toMatch(/Looking for/);
    rerender(<Choice count={0} />);
    expect(screen.getByRole("status").textContent).toMatch(/^No paragraph/);
    rerender(<Choice count={2} />);
    expect(screen.getByRole("status").textContent).toMatch(/solid outline/);
  });

  it("says when they did not arrive, and when there is nothing to look in", () => {
    const { rerender } = render(<Choice failed />);
    const hint = () => screen.getByRole("status").textContent;
    expect(hint()).toMatch(/^Tap or click a line/);
    fireEvent.click(screen.getByRole("radio", { name: "Paragraph" }));
    expect(hint()).toMatch(/could not be loaded.*again/);
    rerender(<Choice />);
    expect(hint()).toMatch(/Looking for/);
    rerender(<Choice empty />);
    expect(hint()).toMatch(/no text/);
  });

  it("chosen again, asks again", () => {
    const onUnit = vi.fn();
    render(
      <TextUnitChoice unit="paragraph" onUnit={onUnit} count={null} failed />,
    );
    fireEvent.click(screen.getByRole("radio", { name: "Paragraph" }));
    expect(onUnit).toHaveBeenCalledWith("paragraph");
  });
});

describe("the finished view", () => {
  it("draws the lines from the first changed one, and covers what they replace", () => {
    const { container } = render(
      <svg>
        <ParagraphWords obj={obj("x")} kit={kit} hideWords={false} />
      </svg>,
    );
    const lines = [...container.querySelectorAll("[data-paragraph-line]")];
    expect(
      lines.map((l) => [
        l.textContent,
        l.getAttribute("y"),
        l.getAttribute("textLength"),
      ]),
    ).toEqual([
      ["three six", "212", "70"],
      ["four", "236", "30"],
    ]);
    const covers = [...container.querySelectorAll("[data-cover]")];
    expect(covers).toHaveLength(1);
    // Clear of the line above, which the page still shows.
    expect(Number(covers[0]!.getAttribute("y"))).toBeGreaterThan(200);
    // And past the last letter, which reaches further than its own width.
    const right =
      Number(covers[0]!.getAttribute("x")) +
      Number(covers[0]!.getAttribute("width"));
    expect(right).toBeGreaterThanOrEqual(20 + 65 + 2);
  });
});

it("a line edited by itself is as faint on the page as in the file", () => {
  // Black on the page and 0.3 in the file until 2026-12-26.
  const { paragraph: _, ...line } = obj("New words");
  const shape = (opacity?: number) => {
    const { container } = render(
      <svg>
        {/* The cover is under everything since 2026-12-28: the words of a
            longer line lie over its other covers. */}
        <LinesUnder
          lines={[{ ...line, opacity }]}
          pushed={{ edits: new Map(), mates: [], over: new Map() }}
          kit={kit}
        />
        <ObjectShape obj={{ ...line, opacity }} kit={kit} />
      </svg>,
    );
    const [cover, words] = ["[data-cover]", "text"].map((q) =>
      container.querySelector(q)!,
    );
    cleanup();
    return [cover!.getAttribute("opacity"), words!.getAttribute("opacity")];
  };
  // The cover over the old words is not.
  expect(shape(0.3)).toEqual([null, "0.3"]);
  expect(shape()).toEqual([null, null]);
});

describe("the note", () => {
  const text = (o: RetypedText) => paragraphNote(o).tag;
  it("names the font, or why there is none", () => {
    expect(text(obj("x"))).toBe("Own font: Aptos");
    expect(
      text(obj("x", { face: { kind: "substituted", label: "Helvetica" } })),
    ).toBe("Font substituted: Helvetica");
    expect(text(obj("x", { face: { kind: "refused", label: "Hebrew" } }))).toBe(
      "Can't be written: Hebrew",
    );
    expect(text(obj("x", { face: { kind: "asking", label: "" } }))).toMatch(
      /Looking/,
    );
    expect(text(obj(" \n"))).toMatch(/will be deleted/);
  });

  it("speaks of lines that stay only when some do", () => {
    expect(paragraphNote(obj("x")).panel).toMatch(/lines above/);
    expect(paragraphNote(obj("x", { kept: 0 })).panel).not.toMatch(
      /lines above/,
    );
  });
});

describe("the box", () => {
  const open = (o: RetypedText, viewWidth = 400) => {
    const onDone = vi.fn();
    render(
      <ParagraphBox
        obj={o}
        text={o.text}
        kit={kit}
        scale={1}
        pageWidth={300}
        viewWidth={viewWidth}
        onChange={() => {}}
        onDone={onDone}
      />,
    );
    return { onDone, box: screen.getByRole("textbox") };
  };

  it("Enter starts a line; Escape and Ctrl+Enter finish", () => {
    const { onDone, box } = open(obj("x"));
    expect(document.activeElement).toBe(box);
    expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(true);
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "Enter", ctrlKey: true });
    expect(onDone).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(box, { key: "Escape" });
    expect(onDone).toHaveBeenCalledTimes(2);
  });

  it("finished with nothing changed gives the focus to the outline it is again", async () => {
    // It fell to the document: the edited paragraph it was opened from is gone.
    const outline = (text: string) => ({
      key: text,
      page: 0,
      rect: { x: 0, y: 0, width: 10, height: 10 },
      p: { text } as never,
    });
    const page = (inside: ReactNode) => (
      <div data-editor-viewport="" tabIndex={0}>
        <div data-editor-page="0">{inside}</div>
      </div>
    );
    const shown = obj("x");
    const boxOf = (
      <ParagraphBox
        obj={shown}
        text="x"
        kit={kit}
        scale={1}
        pageWidth={300}
        viewWidth={400}
        onChange={() => {}}
        onDone={() => act(() => rerender(page(after)))}
      />
    );
    let after: ReactNode = null;
    const { rerender, container } = render(page(<button>was it</button>));
    const open = () => {
      act(() => rerender(page(<button>was it</button>)));
      screen.getByText("was it").focus();
      act(() =>
        rerender(
          page(
            <>
              <button>was it</button>
              {boxOf}
            </>,
          ),
        ),
      );
      fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" });
    };
    after = (
      <svg>
        {["Another one", shown.original].map((text) => (
          <ParagraphOutlineBox
            key={text}
            outline={outline(text)}
            scale={1}
            onStart={() => {}}
          />
        ))}
      </svg>
    );
    open();
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("data-paragraph-key")).toBe(
        shown.original,
      ),
    );
    // By line, there are no outlines: the pages have it.
    after = null;
    open();
    await waitFor(() =>
      expect(document.activeElement).toBe(
        container.querySelector("[data-editor-viewport]"),
      ),
    );
  });

  it.each([
    ["over text", /Runs over the text below/],
    ["off the page", /Runs off the page. Apply is refused/],
  ] as const)("warns while it is typed: %s", (warning, words) => {
    open(obj("x", { warning }));
    expect(screen.getByRole("status").textContent).toMatch(words);
  });

  it.each([
    ["upright", 0, 20 - 9.5 + 24],
    ["turned a quarter", 90, 20 + 103],
  ])(
    "near the top of the page its note goes under it: %s",
    (_, angle, bottom) => {
      const { box } = open({ ...obj("x"), baseY: 20, angle });
      const note = document.querySelector<HTMLElement>(
        "[data-paragraph-note]",
      )!;
      expect(box.parentElement!.contains(note)).toBe(false);
      const place = note.parentElement!.style;
      expect(place.transform).toBe("");
      expect(parseFloat(place.top)).toBeCloseTo(bottom + 6);
    },
  );

  it.each([
    ["substituted", "Helvetica", /Font substituted: Helvetica/],
    ["refused", "Hebrew", /Can't be written: Hebrew/],
  ] as const)("says it to a screen reader: %s", (kind, label, words) => {
    // Until 2026-12-26 only the warnings were live, and the note was not.
    open(obj("x", { face: { kind, label } }));
    expect(screen.getByRole("status").textContent).toMatch(words);
  });

  it("its note is no wider than the view", () => {
    open(obj("x"), 150);
    const note = document.querySelector<HTMLElement>("[data-paragraph-note]")!;
    expect(parseFloat(note.style.maxWidth)).toBeLessThan(150);
    expect(note.className).toContain("sticky");
  });

  it("has no warning when there is nothing to warn of", () => {
    open(obj("x"));
    expect(screen.getByRole("status").textContent).toBe("Own font: Aptos");
  });
});
