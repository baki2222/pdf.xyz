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
import { FindFields, findDeps, type Found } from "./find-fields";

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
  const [bytes] = useState(() => new Uint8Array(1));
  return (
    <FindFields
      key={place}
      place="beside"
      bytes={bytes}
      pages={pages}
      frames={[frame, frame]}
      objects={objects}
      boundsOf={(o) => o as unknown as Rect}
      takenNames={() => new Set(["email"])}
      found={found}
      onFound={setFound}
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
