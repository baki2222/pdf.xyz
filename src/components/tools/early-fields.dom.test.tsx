// @vitest-environment jsdom
/**
 * What a visitor does to a server-rendered field before React has the page
 * (2026-12-24): it stays, and the form hears of it. The page is rendered to a
 * string, used as plain HTML, and then hydrated, as on a slow line.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import {
  lazy,
  startTransition,
  Suspense,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EarlyFields } from "./early-fields";

const START = {
  words: "",
  code: "",
  address: "https://",
  copies: "1",
  scans: false,
  comments: true,
  side: "left",
  paper: "a4",
};
type State = typeof START;
let state: State;
let changes: string[];

/** A form as the tools have them: every field is React's own. */
function Form({ region }: { region?: string }) {
  const [form, setForm] = useState<Partial<State>>({});
  // The first render agrees with the server; the page's own choice follows, as
  // the paper size does (`useRegionalPaper`).
  const here = useSyncExternalStore(
    () => () => {},
    () => region,
    () => undefined,
  );
  const now = { ...START, ...(here ? { paper: here } : {}), ...form };
  useEffect(() => {
    state = now;
  });
  const set = (patch: Partial<State>) => {
    changes.push(...Object.keys(patch));
    // From the render, not from the last state, as many of the forms do it:
    // two fields given back at once must not lose the first.
    setForm({ ...form, ...patch });
  };
  return (
    <form>
      <textarea
        aria-label="words"
        value={now.words}
        onChange={(e) => set({ words: e.target.value })}
      />
      <input
        aria-label="code"
        value={now.code}
        onChange={(e) => set({ code: e.target.value.toUpperCase() })}
      />
      <input
        type="url"
        aria-label="address"
        value={now.address}
        onChange={(e) => set({ address: e.target.value })}
      />
      <input
        type="number"
        aria-label="copies"
        value={now.copies}
        onChange={(e) => set({ copies: e.target.value })}
      />
      <input
        type="checkbox"
        aria-label="scans"
        checked={now.scans}
        onChange={(e) => set({ scans: e.target.checked })}
      />
      <input
        type="checkbox"
        aria-label="comments"
        checked={now.comments}
        onChange={(e) => set({ comments: e.target.checked })}
      />
      {["left", "right"].map((side) => (
        <input
          key={side}
          type="radio"
          name="side"
          aria-label={side}
          checked={now.side === side}
          onChange={() => set({ side })}
        />
      ))}
      <select
        aria-label="paper"
        value={now.paper}
        onChange={(e) => set({ paper: e.target.value })}
      >
        {["a4", "letter", "legal"].map((size) => (
          <option key={size}>{size}</option>
        ))}
      </select>
      <input aria-label="uncontrolled" defaultValue="mine" />
    </form>
  );
}

let root: Root | null = null;
let box: HTMLElement;
const field = <T extends Element = HTMLInputElement>(name: string) =>
  box.querySelector<T>(`[aria-label="${name}"]`)!;

/** The cure's looks for a late part; React's own work goes on. */
const heldTimers = () =>
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

/** Waits for React alone: `waitFor` would run the held timers too. */
async function until(done: () => boolean) {
  for (let turns = 0; turns < 2000 && !done(); turns += 1)
    await new Promise((next) => setImmediate(next));
  expect(done()).toBe(true);
}

/** What a browser does when a visitor uses the field. */
function use(name: string, value: string | boolean) {
  const el = field(name);
  if (typeof value === "boolean") el.checked = value;
  else el.value = value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
/** Past React's own setter, as a visitor's change goes. */
function setQuietly(name: string, value: string) {
  const el = field(name);
  Object.getOwnPropertyDescriptor(
    Object.getPrototypeOf(el),
    "value",
  )!.set!.call(el, value);
}
/** One key at the end of what the field holds NOW, as a browser does it. */
function press(name: string, key: string) {
  const el = field(name);
  el.dispatchEvent(new Event("beforeinput", { bubbles: true }));
  setQuietly(name, el.value + key);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
const page = (form: ReactNode) => (
  <>
    <EarlyFields />
    <p aria-label="shell">All of the page but the form.</p>
    {form}
  </>
);
function serve(content: ReactNode) {
  changes = [];
  state = START;
  box = document.createElement("main");
  box.innerHTML = renderToString(content);
  document.body.append(box);
}
/** React's own order of things: `act` would hold every change to its end. */
async function hydrate(content: ReactNode) {
  const warned = vi.fn();
  root = hydrateRoot(box, content, { onRecoverableError: warned });
  // Not `waitFor`, which would run the held timers too.
  while (!hydrated(field("shell")))
    await new Promise((done) => setImmediate(done));
  return warned;
}
const hydrated = (el: Element) =>
  Object.keys(el).some((key) => key.startsWith("__reactProps$"));

const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
let actWas: boolean | undefined;
beforeEach(() => {
  actWas = env.IS_REACT_ACT_ENVIRONMENT;
  env.IS_REACT_ACT_ENVIRONMENT = false;
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  root?.unmount();
  root = null;
  box.remove();
  env.IS_REACT_ACT_ENVIRONMENT = actWas;
});

const USED: [string, string | boolean, Partial<State>][] = [
  ["words", "typed early", { words: "typed early" }],
  ["address", "https://example.com", { address: "https://example.com" }],
  ["address", "", { address: "" }],
  ["copies", "7", { copies: "7" }],
  ["code", "ab", { code: "AB" }],
  ["scans", true, { scans: true }],
  ["comments", false, { comments: false }],
  ["right", true, { side: "right" }],
  ["paper", "legal", { paper: "legal" }],
];

describe("a field used before React has the page", () => {
  it("control: without the cure React never hears of it", async () => {
    const content = (
      <>
        <p aria-label="shell" />
        <Form />
      </>
    );
    serve(content);
    use("words", "typed early");
    use("scans", true);
    await hydrate(content);
    await vi.waitFor(() => expect(hydrated(field("words"))).toBe(true));
    // Health: the form works, and knows of this one change only.
    field("comments").click();
    await vi.waitFor(() =>
      expect(state).toEqual({ ...START, comments: false }),
    );
  });

  for (const [name, value, patch] of USED)
    it(`${name} = ${JSON.stringify(value)} is in the form, and in the field`, async () => {
      serve(page(<Form />));
      use(name, value);
      const warned = await hydrate(page(<Form />));
      await vi.waitFor(() => expect(state).toEqual({ ...START, ...patch }));
      const el = field(name);
      expect(typeof value === "boolean" ? el.checked : el.value).toBe(
        name === "code" ? "AB" : value,
      );
      expect(changes).toEqual(Object.keys(patch));
      expect(warned).not.toHaveBeenCalled();
    });

  it("all of them at once, and none is lost to another", async () => {
    serve(page(<Form />));
    const last = new Map(USED.map(([name, value]) => [name, value]));
    for (const [name, value] of last) use(name, value);
    await hydrate(page(<Form />));
    await vi.waitFor(() =>
      expect(state).toEqual(Object.assign({}, START, ...USED.map((u) => u[2]))),
    );
  });

  it("wins over what the page sets by itself, and an untouched field does not", async () => {
    for (const [early, paper] of [
      ["legal", "legal"],
      // What the page chose too: there is nothing to give back.
      ["letter", "letter"],
      [null, "letter"],
    ] as const) {
      serve(page(<Form region="letter" />));
      use("words", "typed early");
      if (early) use("paper", early);
      await hydrate(page(<Form region="letter" />));
      await vi.waitFor(() => expect(state.words).toBe("typed early"));
      expect(state.paper).toBe(paper);
      expect(changes.includes("paper")).toBe(early === "legal");
      root?.unmount();
      box.remove();
    }
  });

  it("in a part of the page that React reaches later", async () => {
    let arrive!: () => void;
    const Late = lazy(
      () =>
        new Promise<{ default: typeof Form }>((done) => {
          arrive = () => done({ default: Form });
        }),
    );
    // The server had it: only the browser waits for the part.
    serve(
      page(
        <Suspense>
          <Form />
        </Suspense>,
      ),
    );
    use("words", "before");
    const content = page(
      <Suspense>
        <Late />
      </Suspense>,
    );
    use("address", "https://example.com");
    heldTimers();
    await hydrate(content);
    // React has the page now, and not this part of it.
    vi.advanceTimersByTime(1000);
    use("words", "before and between");
    use("scans", true);
    vi.advanceTimersByTime(1000);
    expect(changes).toEqual([]);
    arrive();
    await vi.waitFor(() =>
      expect(state).toEqual({
        ...START,
        words: "before and between",
        address: "https://example.com",
        scans: true,
      }),
    );
  });

  it("is given back before the page's next change empties it", async () => {
    // The region's paper is such a change: it comes right after hydration.
    const content = page(<Form region="letter" />);
    serve(content);
    use("words", "typed ear");
    // No look is due while the timers are held: only the first one can do it.
    heldTimers();
    await hydrate(content);
    await until(() => state.words === "typed ear");
    // Health: the page did change itself.
    expect(state.paper).toBe("letter");
    expect(field("words").value).toBe("typed ear");
    press("words", "l");
    press("words", "y");
    await vi.waitFor(() => expect(state.words).toBe("typed early"));
    expect(field("words").value).toBe("typed early");
  });

  it.each([
    ["it stood there before React had the page", "read"],
    ["the last key left it there", "key"],
    ["it was moved without typing", "move"],
  ])("puts the caret back where the visitor had it: %s", async (_, how) => {
    let arrive: (() => void) | undefined;
    const Late = lazy(
      () =>
        new Promise<{ default: typeof Form }>((done) => {
          arrive = () => done({ default: Form });
        }),
    );
    serve(
      page(
        <Suspense>
          <Form />
        </Suspense>,
      ),
    );
    const el = field<HTMLTextAreaElement>("words");
    el.focus();
    use("words", "ello wrld");
    use("address", "https://example.com");
    if (how === "read") {
      // Said before there is anyone to hear it.
      const said = new Promise((done) =>
        document.addEventListener("selectionchange", done, { once: true }),
      );
      el.setSelectionRange(0, 2);
      await said;
    }
    heldTimers();
    await hydrate(
      page(
        <Suspense>
          <Late region="letter" />
        </Suspense>,
      ),
    );
    if (how === "key") {
      setQuietly("words", "hello wrld");
      el.setSelectionRange(0, 2);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
    if (how === "move") {
      el.setSelectionRange(0, 2);
      document.dispatchEvent(new Event("selectionchange"));
    }
    await until(() => arrive !== undefined);
    arrive!();
    await until(() => el.value === "");
    // An emptied box has its caret at 0, and says so.
    document.dispatchEvent(new Event("selectionchange"));
    vi.advanceTimersByTime(1000);
    const text = how === "key" ? "hello wrld" : "ello wrld";
    await until(() => state.words === text);
    expect([el.value, el.selectionStart, el.selectionEnd]).toEqual([
      text,
      0,
      2,
    ]);
    // The other field that was written back has a caret of its own.
    expect(state.address).toBe("https://example.com");
    expect(field("address").selectionStart).toBe("https://example.com".length);
  });

  it("gives a number back too, which does not tell where its caret is", async () => {
    let arrive: (() => void) | undefined;
    const Late = lazy(
      () =>
        new Promise<{ default: typeof Form }>((done) => {
          arrive = () => done({ default: Form });
        }),
    );
    serve(
      page(
        <Suspense>
          <Form />
        </Suspense>,
      ),
    );
    field("copies").focus();
    use("copies", "7");
    // Health: asked for it, such a field refuses.
    expect(field("copies").selectionStart).toBeNull();
    heldTimers();
    await hydrate(
      page(
        <Suspense>
          <Late region="letter" />
        </Suspense>,
      ),
    );
    await until(() => arrive !== undefined);
    arrive!();
    await until(() => field("copies").value === "1");
    vi.advanceTimersByTime(1000);
    await until(() => state.copies === "7");
    expect(field("copies").value).toBe("7");
  });

  it("is not written to when it still holds the text", async () => {
    serve(page(<Form />));
    use("words", "hello wrld");
    const el = field<HTMLTextAreaElement>("words");
    el.setSelectionRange(7, 7);
    await hydrate(page(<Form />));
    await vi.waitFor(() => expect(state.words).toBe("hello wrld"));
    expect([el.selectionStart, el.value]).toEqual([7, "hello wrld"]);
  });

  it("keeps the text when a key comes before the next look at a late part", async () => {
    let arrive: (() => void) | undefined;
    const Late = lazy(
      () =>
        new Promise<{ default: typeof Form }>((done) => {
          arrive = () => done({ default: Form });
        }),
    );
    serve(
      page(
        <Suspense>
          <Form />
        </Suspense>,
      ),
    );
    use("words", "typed ear");
    heldTimers();
    await hydrate(
      page(
        <Suspense>
          <Late region="letter" />
        </Suspense>,
      ),
    );
    use("paper", "legal");
    await until(() => arrive !== undefined);
    arrive!();
    // Health: no look has been due, and React has emptied the box.
    await until(() => field("words").value === "");
    expect(changes).toEqual([]);
    // Chosen anew, which no key announces: the last choice is the one.
    setQuietly("paper", "a4");
    field("paper").dispatchEvent(new Event("input", { bubbles: true }));
    field("paper").dispatchEvent(new Event("change", { bubbles: true }));
    press("words", "l");
    press("words", "y");
    await vi.waitFor(() => expect(state.words).toBe("typed early"));
    vi.advanceTimersByTime(1000);
    expect(field("words").value).toBe("typed early");
    expect(state).toMatchObject({ words: "typed early", paper: "a4" });
  });

  it("stops looking when the field is gone, and when the page is", async () => {
    const Never = lazy(() => new Promise<{ default: typeof Form }>(() => {}));
    for (const gone of ["field", "page"]) {
      serve(
        page(
          <Suspense>
            <Form />
          </Suspense>,
        ),
      );
      use("words", "typed early");
      heldTimers();
      await hydrate(
        page(
          <Suspense>
            <Never />
          </Suspense>,
        ),
      );
      vi.advanceTimersByTime(1000);
      expect(vi.getTimerCount()).toBe(1);
      if (gone === "field") field("words").remove();
      else root!.unmount();
      vi.advanceTimersByTime(gone === "field" ? 50 : 0);
      expect(vi.getTimerCount(), gone).toBe(0);
      vi.useRealTimers();
      root!.unmount();
      box.remove();
    }
  });

  it.each([
    ["the first one", "", "t"],
    ["one more", "typed earl", "typed early"],
  ])(
    "keeps the key pressed while React took the page: %s",
    async (_, before, after) => {
      // Next hydrates in a transition, which React does in slices: a slow phone
      // has time for a key between two of them, after the fields were read.
      const real = performance.now.bind(performance);
      let ahead = 0;
      vi.spyOn(performance, "now").mockImplementation(() => real() + ahead);
      const paused = vi.fn(() => void (ahead += 1000));
      function Slice() {
        if (typeof window !== "undefined") paused();
        return null;
      }
      const content = (
        <>
          <EarlyFields />
          <Slice />
          <Form />
        </>
      );
      serve(content);
      paused.mockClear();
      if (before) use("words", before);
      startTransition(() => {
        root = hydrateRoot(box, content);
      });
      while (paused.mock.calls.length === 0)
        await new Promise((done) => setImmediate(done));
      // Health: React is in the middle of it.
      expect(hydrated(field("words"))).toBe(false);
      press("words", after.at(-1)!);
      await vi.waitFor(() => expect(state.words).toBe(after));
      expect(field("words").value).toBe(after);
    },
  );

  it.each([
    ["the first one", "", "t"],
    ["one more", "typed earl", "typed early"],
  ])(
    "keeps the key pressed when React has marked the field and is not done: %s",
    async (_, before, after) => {
      // A part of the page is taken in slices too. React marks a field as its
      // own on the way, and lets the field's events pass by until the end.
      const real = performance.now.bind(performance);
      let ahead = 0;
      vi.spyOn(performance, "now").mockImplementation(() => real() + ahead);
      const paused = vi.fn(() => void (ahead += 1000));
      function Slice() {
        if (typeof window !== "undefined") paused();
        return null;
      }
      const content = page(
        <Suspense>
          <Form region="letter" />
          <Slice />
          <p aria-label="end" />
        </Suspense>,
      );
      serve(content);
      paused.mockClear();
      if (before) use("words", before);
      await hydrate(content);
      while (paused.mock.calls.length === 0)
        await new Promise((done) => setImmediate(done));
      // Health: the field is marked, and the part is not done.
      expect(hydrated(field("words"))).toBe(true);
      expect(hydrated(field("end"))).toBe(false);
      press("words", after.at(-1)!);
      await vi.waitFor(() => expect(state.words).toBe(after));
      expect(field("words").value).toBe(after);
      expect(state.paper).toBe("letter");
    },
  );

  it("after Back only a long text is taken: a tick may have landed on another box", async () => {
    const entries = vi.fn(() => [{ type: "back_forward" }]);
    vi.stubGlobal("performance", {
      now: performance.now.bind(performance),
      getEntriesByType: entries,
    });
    serve(page(<Form />));
    use("words", "a long text");
    use("scans", true);
    use("paper", "legal");
    await hydrate(page(<Form />));
    await vi.waitFor(() => expect(state.words).toBe("a long text"));
    expect(changes).toEqual(["words"]);
    expect(entries).toHaveBeenCalledWith("navigation");
  });

  it("a field that is React's already is left to React", async () => {
    serve(page(<Form />));
    await hydrate(page(<Form />));
    heldTimers();
    // Set by the page's own code, which React does not hear of either.
    field("words").value = "set without an event";
    // Mounted again, as after a move inside the site.
    const second = createRoot(document.createElement("div"));
    const looked = vi.spyOn(document, "querySelectorAll");
    second.render(<EarlyFields />);
    await vi.waitFor(() => expect(looked).toHaveBeenCalled());
    looked.mockRestore();
    // Typed now: heard once, though the form keeps something else.
    press("code", "a");
    await vi.waitFor(() => expect(state.code).toBe("A"));
    vi.advanceTimersByTime(1000);
    expect(changes).toEqual(["code"]);
    second.unmount();
  });

  it("leaves a field alone that is not one of the page's", async () => {
    serve(page(<Form />));
    await hydrate(page(<Form />));
    heldTimers();
    const added = document.body.appendChild(document.createElement("input"));
    added.value = "a browser extension's";
    added.dispatchEvent(new Event("input", { bubbles: true }));
    expect(vi.getTimerCount()).toBe(0);
    added.remove();
  });

  it("the browser's own field keeps what it had", async () => {
    serve(page(<Form />));
    use("uncontrolled", "typed early");
    use("copies", "7");
    await hydrate(page(<Form />));
    await vi.waitFor(() => expect(state.copies).toBe("7"));
    expect(field("uncontrolled").value).toBe("typed early");
    expect(changes).toEqual(["copies"]);
  });
});

/**
 * The cure reads what React keeps on its elements, which React may rename in
 * any release. Without the first or the last, early text is lost again; with
 * the middle one gone, only a letter now and then, which no browser test sees
 * each time. The pages run Next's own copy of React, not the package's.
 */
describe("React still keeps what the cure reads", () => {
  const compiled = path.join(
    path.dirname(createRequire(import.meta.url).resolve("next/package.json")),
    "dist/compiled",
  );
  const copies = readdirSync(compiled).filter((name) =>
    name.startsWith("react-dom"),
  );
  it("finds Next's copies", () => {
    expect(copies).toContain("react-dom");
  });
  it.each(copies)("in next/dist/compiled/%s", (name) => {
    const source = readFileSync(
      path.join(compiled, name, "cjs/react-dom-client.production.js"),
      "utf8",
    );
    for (const kept of ["__reactProps$", "__reactFiber$", "._valueTracker"])
      expect(source, kept).toContain(kept);
    // 4098 is Placement and Hydrating; what the server sent is never placed.
    const mounted = /function getNearestMountedFiber\(fiber\) \{[^}]*\}/.exec(
      source,
    )?.[0];
    expect(mounted).toMatch(/\.flags & 4098\b/);
    expect(mounted).toContain(".return");
    // Set on the way through what the server sent (some releases set it together
    // with another flag, as one number), and taken off at the end.
    const set = /\.flags & -3\) \| (\d+)/.exec(source)?.[1];
    expect(Number(set) & 4096, `set as ${set}`).toBe(4096);
    expect(source).toMatch(/flags & 4096 && \(finishedWork\.flags &= -4097\)/);
  });
});
