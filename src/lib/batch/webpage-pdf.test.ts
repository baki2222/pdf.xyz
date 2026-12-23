import { describe, expect, it } from "vitest";
import { webpageBookmark } from "./webpage-pdf";

/**
 * A web page's bookmark in the joined PDF. For a page with no title Chromium
 * writes the address as the PDF's title, and not as it was typed. These pairs
 * were read on 2026-12-23 from PDFs printed by the worker image's own
 * Chromium (156, Debian). Chrome on Windows keeps the whole address, so
 * `join.chromium.test.ts` passed there and failed on Linux.
 */
const STAND_INS: [address: string, title: string][] = [
  ["http://public.example:8123/untitled", "public.example:8123/untitled"],
  ["http://public.example:8123/", "public.example:8123"],
  [
    "http://www.public.example:8123/a%20b/%E0%A6%95?q=1&r=a%2Fb#top",
    "public.example:8123/a b/ক?q=1&r=a%2Fb#top",
  ],
];

describe("webpageBookmark", () => {
  it.each(STAND_INS)(
    "%s with no title: the whole address",
    (address, title) => {
      expect(title).not.toBe(address);
      expect(webpageBookmark(title, address)).toBe(address);
      expect(webpageBookmark(address, address)).toBe(address);
      expect(webpageBookmark("", address)).toBe(address);
    },
  );

  it("keeps a title the page gave itself, also one that names the site", () => {
    const at = "https://www.example.com/";
    expect(webpageBookmark("Example Domain", at)).toBe("Example Domain");
    expect(webpageBookmark("Example.com", at)).toBe("Example.com");
    expect(webpageBookmark("example.com: terms", at)).toBe(
      "example.com: terms",
    );
    // Another page's address is not this page's.
    expect(webpageBookmark("example.com/terms", at)).toBe("example.com/terms");
  });

  it("reads an address with a broken escape, and a title that has a percent sign", () => {
    const at = "https://public.example/50%";
    expect(webpageBookmark("public.example/50%", at)).toBe(at);
    expect(webpageBookmark("50% off", at)).toBe("50% off");
  });
});
