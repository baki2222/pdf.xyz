// @vitest-environment node
// @native-canvas
/**
 * The last page of a joined PDF, on its own (audit webpage-to-pdf#6): long
 * lists and names no built-in face can draw. `join.chromium.test.ts` reads
 * it back from a joined file.
 */
import { describe, expect, it } from "vitest";
import { LEFT_OUT_TITLE, leftOutPdf } from "./left-out-page";

async function texts(bytes: Uint8Array): Promise<string[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({ data: new Uint8Array(bytes) });
  const doc = await task.promise;
  const out: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const { width, height } = page.getViewport({ scale: 1 });
    const { items } = await page.getTextContent();
    for (const item of items)
      if ("transform" in item && item.str.trim() !== "") {
        // Every line is on the page.
        expect(item.transform[4]).toBeGreaterThan(0);
        expect(item.transform[4] + item.width).toBeLessThanOrEqual(width);
        expect(item.transform[5]).toBeGreaterThan(0);
        expect(item.transform[5]).toBeLessThan(height);
      }
    out.push(items.map((item) => ("str" in item ? item.str : "")).join(""));
  }
  await task.destroy();
  return out;
}

const A4 = { width: 595, height: 842 };

describe("the page that names what a joined PDF leaves out", () => {
  it("runs on to further pages and names every entry", async () => {
    const entries = Array.from({ length: 60 }, (_, i) => ({
      name: `https://a.example/${i}/${"long-path-".repeat(12)}end${i}`,
      reason: `Reason number ${i}.`,
    }));
    const pages = await texts(await leftOutPdf(entries, "Intro.", A4));
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0]).toContain(LEFT_OUT_TITLE);
    const all = pages.join("");
    for (let i = 0; i < entries.length; i++) {
      expect(all).toContain(`end${i}`);
      expect(all).toContain(`Reason number ${i}.`);
    }
  });

  it("a name no face can draw is still named, never a failed download", async () => {
    const [page] = await texts(
      await leftOutPdf(
        [{ name: "https://a.example/\u{1F600}/x\u0007y", reason: "Refused." }],
        "Intro.",
        A4,
      ),
    );
    expect(page).toContain("https://a.example/");
    expect(page).toContain("/x y");
    expect(page).toContain("Refused.");
  });

  it("two scripts together: each address is named by its plain spelling, never by question marks", async () => {
    const names = [
      "https://\u09ac\u09be\u0982\u09b2\u09be.example/\u09aa\u09be\u09a4\u09be",
      "http://localhost/\u65e5\u672c\u8a9e",
      "\u0645\u0648\u0642\u0639.\u0645\u0635\u0631/\u0635\u0641\u062d\u0629",
    ];
    // Together, and the script no face of ours draws alone.
    for (const list of [names, [names[2]!]]) {
      const all = (
        await texts(
          await leftOutPdf(
            list.map((name) => ({ name, reason: "Refused." })),
            "Intro.",
            { width: 1200, height: 842 },
          ),
        )
      ).join("");
      expect(all).not.toContain("?");
      for (const name of list)
        expect(all).toContain(
          new URL(name.includes("://") ? name : `https://${name}`).href,
        );
    }
  });

  it("a very tall or very small page is not copied", async () => {
    for (const size of [
      { width: 1280, height: 14_000 },
      { width: 90, height: 90 },
    ])
      expect(
        (
          await texts(
            await leftOutPdf(
              [{ name: "https://a.example/", reason: "R." }],
              "Intro.",
              size,
            ),
          )
        ).length,
      ).toBe(1);
  });
});
