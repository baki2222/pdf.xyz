/**
 * `htmlPrintWait`'s start-up proof (audit html-to-pdf#6): true on this image,
 * false when the wait is ignored (an older image), when it is always on, and
 * when only one of the two tools passes it on.
 */
import { describe, expect, it } from "vitest";
import type { HtmlRenderOptions } from "@/lib/jobs/html-render-options";
import { createProcessorRegistry } from "../processor";
import { provesHtmlPrintWait } from "./wait-capability";

type Build = typeof createProcessorRegistry;
type Rewrite = (options: HtmlRenderOptions) => HtmlRenderOptions;
const same: Rewrite = (o) => o;

/** The daemon's registry with what reaches the renderer rewritten. */
const rewriting =
  (html: Rewrite, url: Rewrite): Build =>
  (deps) => {
    const chromium = deps!.htmlRender!.chromium!;
    return createProcessorRegistry({
      ...deps,
      htmlRender: {
        ...deps!.htmlRender,
        chromium: {
          ...chromium,
          renderHtml: (bytes, options, ...rest) =>
            chromium.renderHtml(bytes, options && html(options), ...rest),
          renderUrl: (address, options, ...rest) =>
            chromium.renderUrl(address, options && url(options), ...rest),
        },
      },
    });
  };
const never: Rewrite = (o) => ({ ...o, waitSeconds: 0 });

describe("provesHtmlPrintWait", () => {
  it("passes on this image", async () => {
    expect(await provesHtmlPrintWait()).toBe(true);
    expect(await provesHtmlPrintWait(rewriting(same, same))).toBe(true);
  });

  it("fails when the wait is ignored, by both tools or by one", async () => {
    expect(await provesHtmlPrintWait(rewriting(never, never))).toBe(false);
    expect(await provesHtmlPrintWait(rewriting(never, same))).toBe(false);
    expect(await provesHtmlPrintWait(rewriting(same, never))).toBe(false);
  });

  it("fails when every job waits", async () => {
    const always: Rewrite = (o) => ({ ...o, waitSeconds: 5 });
    expect(await provesHtmlPrintWait(rewriting(always, always))).toBe(false);
  });

  it("fails when the large margin arrives as the normal one", async () => {
    const normal: Rewrite = (o) => ({ ...o, margin: "normal" });
    expect(await provesHtmlPrintWait(rewriting(normal, normal))).toBe(false);
  });
});
