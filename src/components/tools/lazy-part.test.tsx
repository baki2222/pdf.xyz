// @vitest-environment jsdom
// The App Router's `next/dynamic`, the one a built page runs. The bare name
// is the Pages Router's outside Next, which swallows a failed import.
import dynamic from "next/dist/shared/lib/app-dynamic";
import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { ErrorBoundary } from "@/components/telemetry/error-boundary";
import { PART_STILL_MISSING, lazyPart } from "./lazy-part";
import { NOTE_DIALOG } from "./lazy-part-dialog";
import { PART_LOAD_FAILED } from "./runner/runner-kit";

/**
 * A part of a tool that does not download costs that part and nothing else.
 *
 * Until 2026-12-23 about 35 files wrote `dynamic(() => import("./x"))`, whose
 * failed import is thrown at the error boundary: on Delete Pages with a file
 * open and the connection gone, "View page 3 larger" replaced the tool, the
 * file and the choices with "This tool hit an unexpected snag". The served
 * page is `e2e/lazy-part-failure.spec.ts`; this is the helper on its own,
 * inside the real `next/dynamic` and `React.lazy`.
 */

afterEach(cleanup);

class Boundary extends Component<{ children: ReactNode }, { hit: boolean }> {
  override state = { hit: false };
  static getDerivedStateFromError() {
    return { hit: true };
  }
  override render() {
    return this.state.hit ? <p>boundary</p> : this.props.children;
  }
}

/** A loader that fails `failures` times, then resolves. */
function flaky<C>(failures: number, component: C) {
  const load = vi.fn(async () => {
    if (load.mock.calls.length <= failures) {
      const error = new Error("Loading chunk 12 failed.");
      error.name = "ChunkLoadError";
      throw error;
    }
    return component;
  });
  return load;
}

const Preview = ({ page }: { page: number }) => <p>preview of page {page}</p>;

const retry = () => screen.getByRole("button", { name: "Try again" });

/** A tool with an option, holding whatever `children` draws for it. */
function Tool({ children }: { children: (page: number) => ReactNode }) {
  const [page, setPage] = useState(1);
  return (
    <Boundary>
      <button onClick={() => setPage((p) => p + 1)}>next</button>
      <output>option {page}</output>
      <Suspense fallback={<p>waiting</p>}>{children(page)}</Suspense>
    </Boundary>
  );
}

const FORMS = {
  "next/dynamic": (load: () => Promise<typeof Preview>) =>
    dynamic(lazyPart(load), { loading: () => <p>waiting</p> }),
  "React.lazy": (load: () => Promise<typeof Preview>) => lazy(lazyPart(load)),
};

describe("a part that does not download", () => {
  it("control: without the helper, the failure takes the whole tool", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const Bare = dynamic(flaky(1, Preview));
    render(<Tool>{(page) => <Bare page={page} />}</Tool>);
    expect(await screen.findByText("boundary")).toBeTruthy();
    expect(screen.queryByText("option 1")).toBeNull();
    vi.mocked(console.error).mockRestore();
  });

  it.each(Object.entries(FORMS))(
    "%s: says so in its place, keeps the tool, and Try again draws it",
    async (_, form) => {
      const load = flaky(2, Preview);
      const Part = form(load);
      render(<Tool>{(page) => <Part page={page} />}</Tool>);
      expect((await screen.findByRole("alert")).textContent).toContain(
        PART_LOAD_FAILED,
      );
      expect(screen.queryByText("boundary")).toBeNull();
      expect(load).toHaveBeenCalledTimes(1);

      // The tool still works, and the part gets the props of the moment.
      fireEvent.click(screen.getByText("next"));
      expect(screen.getByText("option 2")).toBeTruthy();

      await act(async () => fireEvent.click(retry()));
      expect(load).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("alert").textContent).toContain(
        PART_STILL_MISSING,
      );

      await act(async () => fireEvent.click(retry()));
      expect(screen.getByText("preview of page 2")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByText("option 2")).toBeTruthy();
    },
  );

  it("keeps the button while it asks, and gives the focus back to where it was", async () => {
    let arrive!: () => void;
    let calls = 0;
    const Part = lazy(
      lazyPart(() =>
        ++calls === 1
          ? Promise.reject(new Error("gone"))
          : new Promise<typeof Preview>((r) => (arrive = () => r(Preview))),
      ),
    );
    render(<Tool>{(page) => <Part page={page} />}</Tool>);
    await screen.findByRole("alert");
    screen.getByText("next").focus();
    retry().focus();
    fireEvent.click(retry());
    expect(retry().getAttribute("aria-disabled")).toBe("true");
    // Waiting is not a failure: until 2026-12-23 it was drawn as one.
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(/Loading…/).closest("[role=status]")).toBeTruthy();
    expect(document.activeElement).toBe(retry());
    fireEvent.click(retry());
    expect(calls).toBe(2);
    await act(async () => arrive());
    expect(screen.getByText("preview of page 1")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByText("next"));
  });

  it("leaves the focus with a part that takes it", async () => {
    function Field() {
      const ref = useRef<HTMLInputElement>(null);
      useEffect(() => ref.current?.focus(), []);
      return <input aria-label="field" ref={ref} />;
    }
    const Part = lazy(lazyPart(flaky(1, Field)));
    render(<Tool>{() => <Part />}</Tool>);
    await screen.findByRole("alert");
    screen.getByText("next").focus();
    retry().focus();
    await act(async () => fireEvent.click(retry()));
    expect(document.activeElement).toBe(screen.getByLabelText("field"));
  });

  it("asks again by itself the next time it is wanted", async () => {
    const load = flaky(1, Preview);
    const Part = lazy(lazyPart(load));
    const view = (on: boolean) => (
      <Tool>{(page) => on && <Part page={page} />}</Tool>
    );
    const { rerender } = render(view(true));
    await screen.findByRole("alert");
    rerender(view(false));
    await act(async () => rerender(view(true)));
    expect(screen.getByText("preview of page 1")).toBeTruthy();
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe("a part that is a dialog", () => {
  // jsdom has the element and not its method.
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLElement) {
    this.setAttribute("open", "");
    this.querySelector("button")?.focus();
  };
  function Zoom({ onClose }: { onClose: () => void }) {
    // As page-zoom-dialog.tsx: the opener is read when it opens.
    useEffect(() => {
      const opener = document.activeElement as HTMLElement;
      return () => opener.focus();
    }, []);
    return <button onClick={onClose}>close the page</button>;
  }
  const open = async (failures: number) => {
    const Part = dynamic(lazyPart(flaky(failures, Zoom), NOTE_DIALOG), {
      ssr: false,
    });
    function Board() {
      const [zoom, setZoom] = useState(false);
      return (
        <Boundary>
          <button onClick={() => setZoom(true)}>larger</button>
          {zoom && <Part onClose={() => setZoom(false)} />}
        </Boundary>
      );
    }
    render(<Board />);
    screen.getByText("larger").focus();
    fireEvent.click(screen.getByText("larger"));
    await screen.findByRole("alert");
  };

  it("fails as a dialog that can be closed, and the focus goes back", async () => {
    await open(1);
    expect(screen.getByRole("dialog").textContent).toContain(PART_LOAD_FAILED);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByText("larger"));
  });

  it("closes on a click outside it, as the larger view does, not inside", async () => {
    await open(1);
    fireEvent.click(screen.getByRole("alert"));
    expect(screen.getByRole("dialog")).toBeTruthy();
    // A click on the backdrop lands on the dialog element itself.
    fireEvent.click(screen.getByRole("dialog"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByText("larger"));
  });

  it("closes at Escape itself, before the browser's close event", async () => {
    await open(1);
    const escape = new Event("cancel", { cancelable: true });
    fireEvent(screen.getByRole("dialog"), escape);
    expect(escape.defaultPrevented).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByText("larger"));
  });

  it("the dialog that arrives finds the button that opened it", async () => {
    await open(1);
    retry().focus();
    await act(async () => fireEvent.click(retry()));
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByText("close the page"));
    expect(document.activeElement).toBe(screen.getByText("larger"));
  });
});

describe("a part nobody would miss", () => {
  it("is drawn plain, says nothing, and never remounts what it holds", async () => {
    const mounts = vi.fn();
    function Chip() {
      useEffect(() => mounts(), []);
      return <p>chip</p>;
    }
    const load = flaky(1, ({ children }: { children: ReactNode }) => (
      <section aria-label="live">{children}</section>
    ));
    const Box = lazy(lazyPart(load, ({ children }) => <div>{children}</div>));
    const view = (key: number) => (
      <Tool>
        {() => (
          <Box key={key}>
            <Chip />
          </Box>
        )}
      </Tool>
    );
    const { rerender } = render(view(1));
    expect(await screen.findByText("chip")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    // The next one asks, and is not swapped when the answer comes…
    await act(async () => rerender(view(2)));
    expect(load).toHaveBeenCalledTimes(2);
    expect(mounts).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("region")).toBeNull();
    // …which the one after it uses.
    await act(async () => rerender(view(3)));
    expect(screen.getByRole("region")).toBeTruthy();
  });
});

describe("the whole tool", () => {
  // React keeps a rejected `lazy` for good, so drawing the children again
  // threw the same error again: the boundary's "Try again" did nothing after
  // a failed download. Nothing is open yet, so it reloads the page, which is
  // also the only way to a file a deploy has renamed.
  it("the boundary's retry reloads the page after a failed download", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const reload = vi.fn();
    vi.stubGlobal("location", { reload, pathname: "/" });
    try {
      const Runner = dynamic(flaky(1, Preview));
      render(
        <ErrorBoundary>
          <Runner page={1} />
        </ErrorBoundary>,
      );
      await screen.findByText(/unexpected snag/);
      fireEvent.click(retry());
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
      vi.mocked(console.error).mockRestore();
    }
  });

  it("and draws the tool again, without a reload, after any other error", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const reload = vi.fn();
    vi.stubGlobal("location", { reload, pathname: "/" });
    try {
      let broken = true;
      const Runner = () => {
        if (broken) throw new TypeError("x is undefined");
        return <p>tool</p>;
      };
      render(
        <ErrorBoundary>
          <Runner />
        </ErrorBoundary>,
      );
      broken = false;
      fireEvent.click(retry());
      expect(screen.getByText("tool")).toBeTruthy();
      expect(reload).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      vi.mocked(console.error).mockRestore();
    }
  });
});
