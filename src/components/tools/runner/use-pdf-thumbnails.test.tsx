// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { PreviewStatus } from "./runner-kit";
import { openThumbnails, type createThumbnailRenderer } from "@/lib/pdf/render";
import { thumbnailDeps, usePdfThumbnails } from "./use-pdf-thumbnails";

/**
 * A board whose previews failed can draw them after all. Until 2026-12-23 the
 * failure was final: with the connection back the larger view drew its page,
 * and every tile of the board behind it stayed a placeholder until the file
 * was opened again. The served board is in `e2e/pdfjs-worker.spec.ts`.
 */

const net = { down: true, opened: 0, closed: 0, order: [] as number[] };

/** A document that opens or does not, under the real pass over its pages. */
const open: typeof createThumbnailRenderer = async () => {
  net.opened += 1;
  if (net.down) throw new Error("gone");
  return {
    numPages: 5,
    renderPage: async (index) => {
      net.order.push(index);
      return { index, url: `blob:page-${index}`, width: 1, height: 1 };
    },
    destroy: async () => void (net.closed += 1),
  };
};
const { renderer } = thumbnailDeps;

const revoked: string[] = [];
const revoke = URL.revokeObjectURL;
beforeEach(() => {
  thumbnailDeps.renderer = async () => ({
    openThumbnails: (bytes, options) =>
      openThumbnails(bytes, { ...options, open }),
  });
  net.down = true;
  net.opened = net.closed = 0;
  net.order = [];
  revoked.length = 0;
  URL.revokeObjectURL = (url) => void revoked.push(url);
});
afterEach(() => {
  cleanup();
  thumbnailDeps.renderer = renderer;
  URL.revokeObjectURL = revoke;
});

const BYTES = new Uint8Array(1);

function Board({ eagerLimit }: { eagerLimit: number }) {
  const { thumbs, rendered, status, capped, eagerCount, requestPage, retry } =
    usePdfThumbnails(BYTES, 5, { eagerLimit });
  return (
    <>
      <PreviewStatus
        rendered={rendered}
        total={5}
        status={status}
        capped={capped}
        eager={eagerCount}
        onRetry={retry}
      />
      <div>
        {thumbs.map((thumb, i) => (
          <button key={i} onClick={() => requestPage(i)}>
            {thumb ? "drawn" : "blank"}
          </button>
        ))}
      </div>
    </>
  );
}

const drawn = () =>
  screen
    .getAllByRole("button", { name: /drawn|blank/ })
    .map((b) => b.textContent);
const tile = (i: number) =>
  screen.getAllByRole("button", { name: /drawn|blank/ })[i]!;
const again = () => screen.findByRole("button", { name: "Try again" });
const show = (eagerLimit: number) => render(<Board eagerLimit={eagerLimit} />);

describe("the pass over the pages", () => {
  it("draws the eager pages in order, then those asked for, each once", async () => {
    net.down = false;
    show(2);
    await waitFor(() => expect(net.order).toEqual([0, 1]));
    for (const i of [4, 0, 4, 2]) fireEvent.click(tile(i));
    await waitFor(() =>
      expect(drawn()).toEqual(["drawn", "drawn", "drawn", "blank", "drawn"]),
    );
    expect(net.order).toEqual([0, 1, 4, 2]);
  });

  it("closes the document and revokes its images when the board goes", async () => {
    net.down = false;
    show(2);
    await waitFor(() => expect(tile(1).textContent).toBe("drawn"));
    cleanup();
    expect(net.closed).toBe(1);
    expect(revoked).toEqual(["blob:page-0", "blob:page-1"]);
  });
});

describe("previews that failed", () => {
  it("Try again draws them, and the focus goes on to the board", async () => {
    show(5);
    const button = await again();
    expect(screen.getByRole("status").textContent).toMatch(/couldn.t be/);
    net.down = false;
    button.focus();
    fireEvent.click(button);
    expect(document.activeElement).toBe(tile(0));
    await waitFor(() => expect(drawn()).toEqual(Array(5).fill("drawn")));
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("can fail again, and be asked again", async () => {
    show(5);
    fireEvent.click(await again());
    const second = await again();
    expect(net.opened).toBe(2);
    net.down = false;
    fireEvent.click(second);
    await waitFor(() => expect(drawn()).toEqual(Array(5).fill("drawn")));
  });

  it("are asked for once when the browser is back online, with the pages asked for meanwhile", async () => {
    show(1);
    await again();
    fireEvent.click(tile(3));
    net.down = false;
    fireEvent(window, new Event("online"));
    await waitFor(() =>
      expect(drawn()).toEqual(["drawn", "blank", "blank", "drawn", "blank"]),
    );
    // Only a pass that failed is run again.
    fireEvent(window, new Event("online"));
    await act(async () => {});
    expect(net.opened).toBe(2);
    expect(screen.queryByText(/Rendering previews/)).toBeNull();
  });
});
