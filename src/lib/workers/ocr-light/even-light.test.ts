// @vitest-environment node
/**
 * What `even_light.py` does to a page, asked of the file itself.
 *
 * The checks are Python (`src/tests/ocr-light/check_even_light.py`), so they
 * run where Python has Pillow. Where it has not, this file says so by name and
 * proves nothing: the run that must happen is in the worker image, with the
 * Python and the Pillow of the jobs (`pnpm worker:ocr-light-proof`, whose
 * first step they are; `src/deploy/worker-ocr-light-proof.test.ts` holds that
 * step in CI's workflow).
 */
import { describe, expect, it } from "vitest";
import { pythonWithPillow, runLightChecks } from "@/tests/ocr-light/run-checks";

const python = pythonWithPillow();

describe("even_light.py", () => {
  it.skipIf(python !== null)(
    "NOT CHECKED HERE: no Python with Pillow; the worker image's proof checks it",
    () => {},
  );

  it.skipIf(python === null)(
    "passes every check of its own",
    async () => {
      const checks = await runLightChecks(python!);
      // A run that checked little is not a pass.
      expect(checks.length).toBeGreaterThanOrEqual(15);
      expect(checks.filter((check) => !check.ok)).toEqual([]);
    },
    120_000,
  );
});
