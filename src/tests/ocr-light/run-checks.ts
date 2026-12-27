/**
 * Runs `check_even_light.py` and reads its answer. For
 * `src/lib/workers/ocr-light/even-light.test.ts` and, in the worker image,
 * `pnpm worker:ocr-light-proof`.
 */
import { execFile, spawnSync } from "node:child_process";
import path from "node:path";

export interface LightCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export const LIGHT_CHECKS = path.join(
  process.cwd(),
  "src/tests/ocr-light/check_even_light.py",
);

/** The first Python on this host that has Pillow, or null. */
export function pythonWithPillow(): string | null {
  for (const command of ["python3", "python"]) {
    const run = spawnSync(
      command,
      ["-c", "import PIL.Image; print('pillow')"],
      {
        encoding: "utf8",
        windowsHide: true,
        timeout: 30_000,
      },
    );
    if (run.status === 0 && run.stdout.trim() === "pillow") return command;
  }
  return null;
}

/** Rejects when the checks did not run to their end. */
export function runLightChecks(python: string): Promise<LightCheck[]> {
  return new Promise((resolve, reject) => {
    execFile(
      python,
      [LIGHT_CHECKS],
      { timeout: 110_000, windowsHide: true },
      (error, stdout) => {
        if (error) return reject(error);
        resolve(JSON.parse(stdout) as LightCheck[]);
      },
    );
  });
}
