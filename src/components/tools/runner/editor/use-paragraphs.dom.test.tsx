// @vitest-environment jsdom
// @native-canvas
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { useReducer } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { readExportFrames } from "@/lib/pdf/editor-export";
import {
  openRunStyles,
  type RunStyleReader,
} from "@/lib/pdf/editor/run-styles";
import { placeRuns, type TextRun } from "@/lib/pdf/editor/runs";
import { readNotoTtf } from "@/lib/pdf/noto-source";
import { resetFontCache, setFontByteSource } from "@/lib/pdf/unicode-font";
import { plainPage, runsOf } from "@/tests/paragraph-pages";
import {
  editorReducer,
  initialEditorState,
  type EditorAction,
} from "./editor-state";
import { inReadingOrder, isParagraph, useParagraphs } from "./paragraph-editor";

/**
 * The Paragraph choice between the page and the editor's state: what is found,
 * what arrives late, and what does not arrive. The page, its paragraphs and the
 * fonts are real; only the moment they arrive is the test's.
 */

const TEXT = [
  "The garden gate is open on the first Sunday of the",
  "month, and the tea room is open with it. Dogs are",
  "welcome on a lead.",
];
const BELOW = [
  "The back gate is shut on every day but one in the",
  "winter, when the paths are wet and there is a lot",
  "of mud.",
].map((text, i) => ({ text, y: 562 - 14 * i }));

/** The editor's state and the hook over a page of `bytes`, by the paragraph. */
async function open(
  bytes: Uint8Array,
  loadStyles: () => Promise<RunStyleReader> = () => openRunStyles(bytes),
) {
  const frames = await readExportFrames(bytes.slice());
  const items = (await runsOf(bytes))[0]!.map((r) => ({ ...r, height: 11 }));
  const runs: Record<number, TextRun[]> = {
    0: placeRuns(0, items, frames[0]!),
    1: [],
  };
  const near = new Set([0, 1]);
  const both = [frames[0]!, frames[0]!];
  const first = {
    ...initialEditorState({ tool: "edittext", pageCount: 1, locale: "en" }),
  };
  // As after "Insert a blank page after page 1".
  first.pages = [
    first.pages[0]!,
    { ...first.pages[0]!, id: "b", source: null },
  ];
  const { result, rerender } = renderHook(
    ({ on }: { on: boolean }) => {
      const [state, dispatch] = useReducer(editorReducer, first);
      const hook = useParagraphs({
        on,
        state,
        dispatch,
        runs,
        frames: both,
        near,
        loadStyles,
        onNotice: () => {},
      });
      return { ...hook, state, dispatch };
    },
    { initialProps: { on: true } },
  );
  const now = () => result.current;
  const send = (action: EditorAction) => act(() => now().dispatch(action));
  return {
    now,
    send,
    rerender,
    runs,
    /** Retype the paragraph that starts so, and finish. */
    retype(start: string, change: (text: string) => string) {
      const outline = now().found[0]!.find((o) => o.p.text.startsWith(start))!;
      expect(outline).toBeDefined();
      act(() => now().start(outline));
      act(() => now().type(change(outline.p.text)));
      send({ type: "endEdit" });
    },
  };
}

afterEach(cleanup);

describe("what is found", () => {
  it("is known of a page put in, which has no text", async () => {
    const { now } = await open(await plainPage(TEXT));
    await waitFor(() => expect(now().found[0]).toHaveLength(1));
    // Not undefined, which is "still looking".
    expect(now().found[1]).toEqual([]);
  });

  it("stands between the lines of the page as it is read", async () => {
    const { now, runs } = await open(
      await plainPage(["Notices", ...BELOW, { text: "Parking", y: 480 }]),
    );
    await waitFor(() => expect(now().found[0]).toHaveLength(1));
    const [outline] = now().found[0]!;
    const inIt = new Set(outline!.p.runs.flat());
    const lines = runs[0]!.filter((r) => !inIt.has(r));
    expect(
      inReadingOrder(lines, now().found[0]!).map((o) =>
        "p" in o ? "paragraph" : o.str,
      ),
    ).toEqual(["Notices", "paragraph", "Parking"]);
  });
});

it("what did not arrive is said, and asked for again", async () => {
  const bytes = await plainPage(TEXT);
  let asked = 0;
  const { now } = await open(bytes, () =>
    ++asked === 1 ? Promise.reject(new Error("offline")) : openRunStyles(bytes),
  );
  await waitFor(() => expect(now().failed).toBe(true));
  expect(now().found[0]).toBeUndefined();
  act(() => now().retry());
  expect(now().failed).toBe(false);
  await waitFor(() => expect(now().found[0]).toHaveLength(1));
  expect(now().failed).toBe(false);
  expect(asked).toBe(2);
});

describe("a font that comes late", () => {
  /** Fonts are held back until the test lets them go. */
  function held() {
    let go = () => {};
    const gate = new Promise<void>((resolve) => (go = resolve));
    const before = setFontByteSource(async (face) => {
      await gate;
      return readNotoTtf(face);
    });
    resetFontCache();
    return {
      go,
      restore() {
        setFontByteSource(before);
        resetFontCache();
      },
    };
  }
  const CYRILLIC = " Вход свободный.";

  it("lays a finished paragraph out again, and it is no undo step", async () => {
    const fonts = held();
    try {
      const { now, retype } = await open(await plainPage(TEXT));
      await waitFor(() => expect(now().found[0]).toHaveLength(1));
      retype("The garden", (t) => t + CYRILLIC);
      const edit = () => now().state.objects.find(isParagraph)!;
      expect(edit().paragraph.face.kind).toBe("asking");
      const { past } = now().state.history;
      act(() => fonts.go());
      await waitFor(() =>
        expect(edit().paragraph.face).toEqual({
          kind: "substituted",
          label: expect.stringContaining("Noto"),
        }),
      );
      expect(now().state.history.past).toBe(past);
    } finally {
      fonts.restore();
    }
  });

  it("lays out again what is still being typed", async () => {
    const fonts = held();
    try {
      const { now } = await open(await plainPage(TEXT));
      await waitFor(() => expect(now().found[0]).toHaveLength(1));
      act(() => now().start(now().found[0]![0]!));
      act(() => now().type(TEXT.join(" ") + CYRILLIC));
      const kind = () => now().state.editing!.laid!.paragraph!.face.kind;
      expect(kind()).toBe("asking");
      act(() => fonts.go());
      await waitFor(() => expect(kind()).toBe("substituted"));
      expect(now().state.editing!.text).toBe(TEXT.join(" ") + CYRILLIC);
    } finally {
      fonts.restore();
    }
  });
});

it("the warning about the text below follows the edits of that text", async () => {
  const { now, retype, send } = await open(
    await plainPage([...TEXT, ...BELOW]),
  );
  await waitFor(() => expect(now().found[0]).toHaveLength(2));
  const warning = () =>
    now()
      .state.objects.filter(isParagraph)
      .find((o) => o.text)!.paragraph.warning;
  retype(
    "The garden",
    (t) => `${t}${" Bring a chair and a friend.".repeat(4)}`,
  );
  expect(warning()).toBe("over text");
  retype("The back", () => "");
  await waitFor(() => expect(warning()).toBeNull());
  send({ type: "undo" });
  await waitFor(() => expect(warning()).toBe("over text"));
});
