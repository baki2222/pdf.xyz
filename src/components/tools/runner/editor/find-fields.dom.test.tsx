// @vitest-environment jsdom
/**
 * The editor's Find fields panel, pressed the way a visitor presses it. The
 * reader is replaced through the chunk's own seam (`findDeps.detect`), since
 * pdf.js cannot start a worker here: what it finds, and where the fields end
 * up in the file, is found-fields-chain.test.ts, and the whole editor is
 * e2e/edit-pdf-find-fields.spec.ts.
 */
import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { emptyCounts, type FieldProposal } from "@/lib/pdf/form-detect";
import type { DetectReport } from "@/lib/pdf/form-detect-read";
import type { ExportFrame } from "@/lib/pdf/editor/geometry";
import type { EditorObject, FieldObject, Rect } from "@/lib/pdf/editor/model";
import { sourcePages, type PageRef } from "@/lib/pdf/editor/pages";
import { suggestionsFrom } from "@/lib/pdf/editor/found-fields";
import {
  FindFields,
  FoundOutlines,
  FoundWaiting,
  findDeps,
  type Found,
} from "./find-fields";

const real = findDeps.detect;
afterEach(() => {
  findDeps.detect = real;
  cleanup();
});

const frame: ExportFrame = {
  box: { x: 0, y: 0, width: 612, height: 792 },
  rotation: 0,
  width: 612,
  height: 792,
};
const p = (label: string, y: number, page = 1): FieldProposal => ({
  key: `${page}:${label}`,
  page,
  x: 100,
  y,
  width: 200,
  height: 16,
  type: "text",
  label,
  rule: "labelled-rule",
});
const REPORT: DetectReport = {
  pages: [
    {
      page: 1,
      outcome: "found",
      proposals: [p("Full name", 650), p("Email", 610)],
    },
    { page: 2, outcome: "found", proposals: [p("Town", 500, 2)] },
  ],
  counts: emptyCounts(),
  excluded: [],
};

type Options = NonNullable<Parameters<typeof real>[1]>;
let calls: Options[] = [];
let added: FieldObject[][] = [];
let shown: string[] = [];
let said: string[] = [];
const ONE = sourcePages(2);
const TURNED: PageRef[] = [ONE[0]!, { ...ONE[1]!, rotate: 90 }];

function Host({
  pages = ONE,
  objects = [],
  place = "a",
}: {
  pages?: PageRef[];
  objects?: EditorObject[];
  place?: string;
}) {
  const [found, setFound] = useState<Found | null>(null);
  const [halted, setHalted] = useState(false);
  const [bytes] = useState(() => new Uint8Array(1));
  return (
    <FindFields
      key={place}
      place={place === "dock" ? "dock" : "beside"}
      bytes={bytes}
      pages={pages}
      frames={[frame, frame]}
      objects={objects}
      boundsOf={(o) => o as unknown as Rect}
      takenNames={() => new Set(["email"])}
      found={found}
      onFound={setFound}
      halted={halted}
      onHalt={setHalted}
      onSay={(words) => said.push(words)}
      onShow={(f) => shown.push(f.label ?? "")}
      onAdd={(fields) => added.push(fields)}
      onClose={() => {}}
    />
  );
}

function detects(answer: (o: Options) => Promise<DetectReport>) {
  calls = [];
  added = [];
  shown = [];
  said = [];
  findDeps.detect = (_bytes, o) => {
    calls.push(o!);
    return answer(o!);
  };
}
const box = (name: string) =>
  screen.getByRole<HTMLInputElement>("checkbox", { name });
const press = (name: string | RegExp) =>
  fireEvent.click(screen.getByRole("button", { name }));

describe("the editor's Find fields", () => {
  it("lists what it found, all ticked, and adds only what is still ticked, in one go", async () => {
    detects(async () => REPORT);
    render(<Host />);
    await screen.findByRole("button", { name: "Add 3 fields" });
    expect(box("Text field, Full name, page 1").checked).toBe(true);
    expect(added).toEqual([]);
    // It reads the first line out.
    expect(document.activeElement?.textContent).toContain(
      "Found 3 possible fields on 2 of 2 pages",
    );

    fireEvent.click(box("Text field, Full name, page 1"));
    expect(box("Page 1: 1 of 2 ticked").indeterminate).toBe(true);
    press("Add 2 fields");
    expect(added).toHaveLength(1);
    expect(added[0]!.map((f) => [f.page, f.kind, f.fieldType])).toEqual([
      [0, "field", "text"],
      [1, "field", "text"],
    ]);
    // "email" is a name of the form's already.
    expect(added[0]!.map((f) => f.name)).not.toContain("email");
  });

  it("with no field in it, the list's words are the tab stop that scrolls it", async () => {
    detects(async () => REPORT);
    const { unmount } = render(<Host />);
    await screen.findByRole("button", { name: "Add 3 fields" });
    const words = () => document.querySelector("[data-find-fields-summary]")!;
    expect(words().getAttribute("tabindex")).toBe("-1");
    unmount();
    detects(async () => ({
      ...REPORT,
      pages: [1, 2].map((page) => ({
        page,
        outcome: "no-candidates" as const,
      })),
    }));
    render(<Host />);
    await screen.findByText(/Found nothing to suggest/);
    expect(words().getAttribute("tabindex")).toBe("0");
  });

  it("a page's tick takes its rows with it, and none ticked adds nothing", async () => {
    detects(async () => REPORT);
    render(<Host />);
    await screen.findByRole("button", { name: "Add 3 fields" });
    fireEvent.click(box("Page 1: 2 of 2 ticked"));
    fireEvent.click(box("Page 2: 1 of 1 ticked"));
    const add = screen.getByRole("button", { name: "Add 0 fields" });
    expect(add.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(add);
    expect(added).toEqual([]);
    fireEvent.click(box("Page 1: 0 of 2 ticked"));
    screen.getByRole("button", { name: "Add 2 fields" });
  });

  it("a row shows its place, from the pointer and from the keyboard", async () => {
    detects(async () => REPORT);
    render(<Host />);
    await screen.findByRole("button", { name: "Add 3 fields" });
    // The words are the pointer's; the tick box beside them has the name.
    fireEvent.click(
      screen.getByText("Text field, Email", { selector: "button" }),
    );
    act(() => box("Text field, Town, page 2").focus());
    expect(shown).toEqual(["Email", "Town"]);
  });

  it("what is placed on a blank meanwhile takes it off the list", async () => {
    detects(async () => REPORT);
    const { rerender } = render(<Host />);
    await screen.findByRole("button", { name: "Add 3 fields" });
    const answer = {
      id: "t",
      kind: "text",
      page: 0,
      x: 100,
      y: 792 - 666,
      width: 80,
      height: 16,
    } as unknown as EditorObject;
    rerender(<Host objects={[answer]} />);
    screen.getByRole("button", { name: "Add 2 fields" });
    expect(
      screen.queryByRole("checkbox", { name: "Text field, Full name, page 1" }),
    ).toBeNull();
  });

  it("the pages change: the list goes, says why, and is made again for the new ones", async () => {
    detects(async () => REPORT);
    const { rerender } = render(<Host />);
    await screen.findByRole("button", { name: "Add 3 fields" });
    rerender(<Host pages={TURNED} />);
    screen.getByText("The pages changed. Press Find fields again.");
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Add/ })).toBeNull();
    press("Find fields again");
    await waitFor(() => expect(calls).toHaveLength(2));
    expect([1, 2].map(calls[1]!.turn!)).toEqual([0, 90]);
    await screen.findByRole("button", { name: /^Add/ });
  });

  it("the pages change during a search: it stops, and its answer is not used", async () => {
    let finish = (_: DetectReport) => {};
    detects(() => new Promise((resolve) => (finish = resolve)));
    const { rerender } = render(<Host />);
    await waitFor(() => expect(calls).toHaveLength(1));
    rerender(<Host pages={TURNED} />);
    expect(calls[0]!.signal!.aborted).toBe(true);
    await act(async () => finish(REPORT));
    expect(screen.queryByRole("button", { name: /^Add/ })).toBeNull();
    screen.getByText("The pages changed. Press Find fields again.");
  });

  // 2026-12-26: Undo gives the same page list back, and the panel went on
  // saying "Looking at page 4 of 10…" for a search that had been stopped.
  it("the pages change during a search and are put back: it has ended, and can be made again", async () => {
    let wait = true;
    detects((o) => {
      o.onPage!(3, 10);
      return wait ? new Promise(() => {}) : Promise.resolve(REPORT);
    });
    const { rerender } = render(<Host />);
    await screen.findByText("Looking at page 4 of 10…");
    rerender(<Host pages={TURNED} />);
    rerender(<Host pages={ONE} />);
    expect(screen.queryByText(/Looking at/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    wait = false;
    press("Find fields again");
    await screen.findByRole("button", { name: "Add 3 fields" });
    expect(calls).toHaveLength(2);
  });

  it("Cancel stops the search and leaves nothing", async () => {
    let finish = (_: DetectReport) => {};
    detects((o) => {
      o.onPage!(1, 4);
      return new Promise((resolve) => (finish = resolve));
    });
    render(<Host />);
    await screen.findByText("Looking at page 2 of 4…");
    press("Cancel");
    expect(calls[0]!.signal!.aborted).toBe(true);
    await act(async () => finish(REPORT));
    screen.getByText("Stopped. Nothing was added.");
    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  // 2026-12-26: turning a tablet mounts the panel in its other place, and
  // that began the cancelled search again.
  it("a cancelled search stays cancelled when the panel moves", async () => {
    detects(() => new Promise(() => {}));
    const { rerender } = render(<Host />);
    await waitFor(() => expect(calls).toHaveLength(1));
    press("Cancel");
    rerender(<Host place="b" />);
    screen.getByText("Stopped. Nothing was added.");
    expect(calls).toHaveLength(1);
    // Control: asked for, it searches from there.
    press("Find fields again");
    await waitFor(() => expect(calls).toHaveLength(2));
  });

  it("says how many places were filled since, so its first line is not the last word", async () => {
    detects(async () => REPORT);
    const { rerender } = render(<Host />);
    await screen.findByRole("button", { name: "Add 3 fields" });
    expect(screen.queryByText(/off the list/)).toBeNull();
    const at = (id: string, y: number) =>
      ({
        id,
        kind: "text",
        page: 0,
        x: 100,
        y: 792 - y - 16,
        width: 80,
        height: 16,
      }) as unknown as EditorObject;
    rerender(<Host objects={[at("a", 650)]} />);
    screen.getByText(
      "1 place now has something you put on it, so it is off the list.",
    );
    rerender(<Host objects={[at("a", 650), at("b", 610)]} />);
    screen.getByText(
      "2 places now have something you put on them, so they are off the list.",
    );
    rerender(<Host />);
    expect(screen.queryByText(/off the list/)).toBeNull();
  });

  it("Tab comes to Add before the rows, however many there are", async () => {
    detects(async () => REPORT);
    render(<Host />);
    const add = await screen.findByRole("button", { name: "Add 3 fields" });
    const words = document.querySelector("[data-find-fields-summary]")!;
    const FOLLOWS = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(words.compareDocumentPosition(add) & FOLLOWS).toBeTruthy();
    for (const tick of screen.getAllByRole("checkbox"))
      expect(add.compareDocumentPosition(tick) & FOLLOWS).toBeTruthy();
  });

  it("on a phone the first place is shown when the search ends", async () => {
    detects(async () => REPORT);
    const { unmount } = render(<Host place="dock" />);
    await screen.findByRole("button", { name: "Add 3 fields" });
    expect(shown).toEqual(["Full name"]);
    unmount();
    // Beside the pages there is room for both: nothing is moved.
    detects(async () => REPORT);
    render(<Host />);
    await screen.findByRole("button", { name: "Add 3 fields" });
    expect(shown).toEqual([]);
  });

  it("a visitor who went on to something else keeps the focus, and is told", async () => {
    let finish = (_: DetectReport) => {};
    detects(() => new Promise((resolve) => (finish = resolve)));
    render(
      <>
        <input aria-label="elsewhere" />
        <Host place="dock" />
      </>,
    );
    await waitFor(() => expect(calls).toHaveLength(1));
    const other = screen.getByRole("textbox", { name: "elsewhere" });
    act(() => other.focus());
    await act(async () => finish(REPORT));
    expect(document.activeElement).toBe(other);
    expect(said).toEqual([
      expect.stringContaining("Found 3 possible fields on 2 of 2 pages"),
    ]);
    expect(shown).toEqual([]);
  });

  it("the ticked places that are not fields yet are counted for the Apply button", () => {
    const found: Found = {
      for: ONE,
      list: suggestionsFrom(REPORT, ONE, [frame, frame]),
      words: [],
      off: new Set(["2:Town"]),
      at: null,
      Outlines: FoundOutlines,
      Waiting: FoundWaiting,
    };
    const show = (over: Partial<Found>) =>
      render(
        <FoundWaiting
          found={{ ...found, ...over }}
          objects={[]}
          boundsOf={(o) => o as unknown as Rect}
        />,
      ).container.textContent;
    expect(show({})).toBe(
      "2 suggested fields are not added yet: check them, then press “Add 2 fields”.",
    );
    expect(show({ off: new Set(["2:Town", "1:Email"]) })).toBe(
      "1 suggested field is not added yet: check it, then press “Add 1 field”.",
    );
    // None ticked, none forgotten.
    expect(show({ off: new Set(found.list.map((f) => f.key)) })).toBe("");
  });

  it("a search that fails says so, and can be tried again", async () => {
    detects(async () => {
      if (calls.length === 1) throw new Error("The file could not be read.");
      return REPORT;
    });
    render(<Host />);
    await screen.findByText("The file could not be read.");
    press("Try again");
    await screen.findByRole("button", { name: "Add 3 fields" });
  });

  it("moved to another place on the screen, it keeps what was found and unticked", async () => {
    detects(async () => REPORT);
    const { rerender } = render(<Host />);
    await screen.findByRole("button", { name: "Add 3 fields" });
    fireEvent.click(box("Text field, Email, page 1"));
    rerender(<Host place="b" />);
    screen.getByRole("button", { name: "Add 2 fields" });
    expect(box("Text field, Email, page 1").checked).toBe(false);
    expect(calls).toHaveLength(1);
    screen.getByText(/Found 3 possible fields/);
  });
});
