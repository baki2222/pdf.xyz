// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FIRST_LOAD_NOTE,
  SCRIPT_RETRY,
  SCRIPT_RETRY_WAITS,
  ScriptRetry,
} from "./script-retry";

/*
 * The inline script as the page runs it. What the browser and webpack make of
 * it, script by script, is `e2e/first-load-retry.spec.ts`; here are the rules
 * that a served page shows badly: what is left alone, and who hears of a
 * failure when.
 */
const SRC = "/_next/static/chunks/main-app-1.js";

/** Every listener the script adds, so that no test runs with two. */
let listeners: Parameters<typeof window.addEventListener>[] = [];

beforeEach(() => {
  vi.useFakeTimers();
  const add = window.addEventListener.bind(window);
  vi.spyOn(window, "addEventListener").mockImplementation(
    (...args: Parameters<typeof window.addEventListener>) => {
      listeners.push(args);
      add(...args);
    },
  );
  window.eval(SCRIPT_RETRY);
  expect(listeners.map(([type]) => type)).toEqual(["error", "load"]);
});

afterEach(() => {
  for (const args of listeners) window.removeEventListener(...args);
  listeners = [];
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
  for (const key of Object.keys(document))
    if (key.startsWith("__reactContainer$"))
      delete (document as unknown as Record<string, unknown>)[key];
});

function put(src: string, attributes: Record<string, string> = { async: "" }) {
  const script = document.createElement("script");
  for (const [name, value] of Object.entries({ src, ...attributes }))
    script.setAttribute(name, value);
  document.body.append(script);
  return script;
}
const scripts = () => [...document.querySelectorAll("script")];
const fail = (el: Element) => el.dispatchEvent(new Event("error"));
const note = () => document.querySelector("[role=alert]");

describe("a script of the first load that did not arrive", () => {
  it("is asked for again by a new tag with the same attributes, in the same place", () => {
    const first = put(SRC, { async: "", id: "_R_" });
    fail(first);
    expect(scripts()).toEqual([first]);
    vi.advanceTimersByTime(SCRIPT_RETRY_WAITS[0]);
    const [again, ...rest] = scripts();
    expect(rest).toEqual([]);
    expect(again).not.toBe(first);
    expect(again!.getAttribute("src")).toBe(SRC);
    expect(again!.id).toBe("_R_");
    expect(again!.hasAttribute("async")).toBe(true);
  });

  it("webpack, waiting on the failed tag, hears of the last failure only", () => {
    const heard = vi.fn();
    const first = put(SRC);
    fail(first);
    // It finds the tag by its address while the new try is still to come.
    first.onerror = heard;
    for (const wait of SCRIPT_RETRY_WAITS) {
      vi.advanceTimersByTime(wait);
      expect(heard).not.toHaveBeenCalled();
      expect(note()).toBeNull();
      fail(scripts()[0]!);
    }
    expect(heard).toHaveBeenCalledTimes(1);
    // Taken away: a tag that failed is never what webpack waits on next.
    expect(scripts()).toEqual([]);
    expect(note()?.textContent).toContain(FIRST_LOAD_NOTE);
  });

  it("says it once for many scripts, and not at all once React has the page", () => {
    const failAll = (src: string) => {
      put(src);
      fail(scripts().at(-1)!);
      for (const wait of SCRIPT_RETRY_WAITS) {
        vi.advanceTimersByTime(wait);
        fail(scripts().at(-1)!);
      }
    };
    failAll(SRC);
    failAll("/_next/static/chunks/layout-1.js");
    expect(document.querySelectorAll("[role=alert]")).toHaveLength(1);

    note()!.remove();
    Object.assign(document, { __reactContainer$x: {} });
    failAll("/_next/static/chunks/other-1.js");
    expect(note()).toBeNull();
  });

  it.each([
    ["no answer came", [[0, 0]], true],
    ["the answer was an error", [[0, 503]], true],
    [
      "it came at the second request",
      [
        [0, 0],
        [512, 200],
      ],
      false,
    ],
    // Safari's engine, of a file it took from its own cache (2026-12-27). Until
    // then the size alone was asked, and every second visit ran all ten files
    // again: a second webpack and a second React on a page that had worked.
    ["no size, and the browser does not tell the answer", [[0]], false],
    ["no size, but the answer was good", [[0, 200]], false],
    ["the browser knows nothing of it", [], false],
  ] as [string, [size: number, status?: number][], boolean][])(
    "a failure from before the script was there, seen at the load: %s",
    (_, entries, again) => {
      vi.stubGlobal("performance", {
        getEntriesByName: (name: string) =>
          name === new URL(SRC, location.href).href
            ? entries.map(([decodedBodySize, responseStatus]) => ({
                decodedBodySize,
                responseStatus,
              }))
            : [],
      });
      const first = put(SRC);
      window.dispatchEvent(new Event("load"));
      vi.advanceTimersByTime(SCRIPT_RETRY_WAITS[0]);
      vi.unstubAllGlobals();
      expect(scripts()).toHaveLength(1);
      expect(scripts()[0] !== first).toBe(again);
    },
  );

  it.each([
    ["a part the code imported itself", SRC, { "data-webpack": "x" }],
    ["another site's script", "https://example.com/tag.js", { async: "" }],
  ])("leaves %s alone", (_, src, attributes) => {
    const heard = vi.fn();
    const script = put(src, attributes as unknown as Record<string, string>);
    script.onerror = heard;
    fail(script);
    vi.runAllTimers();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(scripts()).toEqual([script]);
  });

  it("an error thrown by code is not its business", () => {
    const event = new ErrorEvent("error", { message: "thrown" });
    const heard = vi.fn();
    window.addEventListener("error", heard);
    window.dispatchEvent(event);
    expect(heard).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
    expect(note()).toBeNull();
  });

  it("is written so that the page can carry it as it is", () => {
    expect(SCRIPT_RETRY).not.toMatch(/<\/|<!--/);
    expect(renderToStaticMarkup(<ScriptRetry />)).toBe(
      `<script>${SCRIPT_RETRY}</script>`,
    );
  });
});
