import { expect, test } from "@playwright/test";
import { injectAxe } from "./axe-inject";
import { fileInput, waitForHydration } from "./helpers";

/**
 * Verify PDF Signatures on a 375 px phone, light and dark: the report fits
 * the screen, its buttons are tall enough for a thumb, and axe finds nothing
 * (contrast included) in any of the answers it is shown.
 */
const SCREEN = 375;
const ADDED = new Set(["second-signature-visible", "long-term"]);
test.use({ viewport: { width: SCREEN, height: 812 } });

for (const colorScheme of ["light", "dark"] as const)
  for (const name of [
    "second-signature-visible",
    "sha1-detached",
    "empty-box",
    "long-field-name",
    "self-made-timestamp",
    "long-term",
  ] as const)
    test(`${name} fits a phone, ${colorScheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
      await page.goto("/tools/verify-pdf-signatures");
      const input = fileInput(page);
      await waitForHydration(input);
      await input.setInputFiles(`src/tests/fixtures/signed-pdf/${name}.pdf`);
      const report = page.locator("[data-signature-report]");
      await expect(report).toBeVisible({ timeout: 30_000 });
      const again = page.getByRole("button", { name: "Check another PDF" });
      await again.scrollIntoViewIfNeeded();
      const box = (await again.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(40);
      const save = report.getByRole("button", { name: /^Save the signed/ });
      expect(await save.count()).toBe(ADDED.has(name) ? 1 : 0);
      if (ADDED.has(name))
        expect((await save.boundingBox())!.height).toBeGreaterThanOrEqual(40);
      const wide = await report.evaluate(
        (el, width) =>
          [...el.querySelectorAll("*")]
            .filter((n) => {
              const r = n.getBoundingClientRect();
              return r.width > 1 && (r.left < 0 || r.right > width);
            })
            .map((n) => n.outerHTML.slice(0, 80)),
        SCREEN,
      );
      expect(wide).toEqual([]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(SCREEN);
      await injectAxe(page);
      const violations = await page.evaluate(async () => {
        const { axe } = window as unknown as {
          axe: {
            run: (
              ctx: Element,
              opts: object,
            ) => Promise<{ violations: { id: string }[]; passes: unknown[] }>;
          };
        };
        const r = await axe.run(
          document.querySelector("[data-signature-report]")!,
          // The tags axe.spec.ts holds every page to.
          {
            runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"],
          },
        );
        return { ids: r.violations.map((v) => v.id), passed: r.passes.length };
      });
      expect(violations.ids).toEqual([]);
      expect(violations.passed, "axe read the report").toBeGreaterThan(5);
      if (process.env.VERIFY_KEEP)
        await report.screenshot({
          path: `${process.env.VERIFY_KEEP}/${name}-${colorScheme}.png`,
        });
    });
