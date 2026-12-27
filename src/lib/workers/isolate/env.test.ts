// @vitest-environment node
/**
 * The child's environment is an allowlist, checked in both directions: every
 * setting the engines in it read is passed on, and no other name is, whatever
 * the daemon holds. Both name sets are READ from the source, never typed.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CHILD_ENV_NAMES, childEnvironment, mayBeInChild } from "./env";
import { runIsolated } from "./runner";

const WORKERS = path.resolve(__dirname, "..");
const LIB = path.resolve(WORKERS, "..");

const namesIn = (file: string) =>
  [
    ...readFileSync(file, "utf8").matchAll(
      /["'`.](PDFXYZ_[A-Z0-9_]*[A-Z0-9])\b/g,
    ),
  ].map((m) => m[1]!);

/** What the child's own engines read: pdftotext's, qpdf's and mutool's config modules. */
const ENGINE_SETTINGS = new Set(
  ["pdf-text", "pdf-structure", "pdf-to-svg"].flatMap((dir) =>
    namesIn(path.join(WORKERS, dir, "native-config.ts")),
  ),
);

/** Every setting named anywhere in the library: the daemon's are among them. */
const ALL_SETTINGS = new Set(
  readdirSync(LIB, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .flatMap((f) => namesIn(path.join(LIB, f))),
);

/** Names that hold a credential, by the shape such names have. */
const SECRET = /KEY|TOKEN|SECRET|PASSWORD|SALT|_URL$|ENDPOINT/;

afterEach(() => vi.unstubAllEnvs());

describe("the child's environment", () => {
  it("health: both name sets were found", () => {
    expect(ENGINE_SETTINGS.size).toBeGreaterThanOrEqual(12);
    expect(ALL_SETTINGS.size).toBeGreaterThan(60);
    const secrets = [...ALL_SETTINGS].filter((n) => SECRET.test(n));
    expect(secrets.length).toBeGreaterThan(8);
    expect(secrets).toContain("PDFXYZ_JOB_SEAL_PRIVATE_KEY");
    expect(secrets).toContain("PDFXYZ_AI_API_KEY");
  });

  it("carries every setting the engines read, except where temp files go", () => {
    const env = Object.fromEntries([...ENGINE_SETTINGS].map((n) => [n, "x"]));
    const carried = childEnvironment(env);
    const left = [...ENGINE_SETTINGS].filter((n) => !(n in carried));
    expect(left.sort()).toEqual([
      "PDFXYZ_PDF_STRUCTURE_TMPDIR",
      "PDFXYZ_PDF_TEXT_TMPDIR",
    ]);
  });

  it("carries nothing else the library names, and no secret", () => {
    const env = Object.fromEntries([...ALL_SETTINGS].map((n) => [n, "x"]));
    const carried = Object.keys(childEnvironment(env)).filter((n) =>
      n.startsWith("PDFXYZ_"),
    );
    expect(carried.length).toBeGreaterThan(0);
    for (const name of carried) expect(ENGINE_SETTINGS.has(name)).toBe(true);
    for (const name of CHILD_ENV_NAMES) expect(name).not.toMatch(SECRET);
  });

  it("is what a real child has, with the daemon's credentials set here", async () => {
    // In this process AND in the settings handed over: neither may leak.
    const secrets = [...ALL_SETTINGS].filter((n) => SECRET.test(n));
    for (const name of secrets) vi.stubEnv(name, "sentinel");
    vi.stubEnv("NODE_OPTIONS", "--no-warnings");
    const outcome = await runIsolated({ task: "probe-env", args: {} }, null, {
      env: { ...process.env, PDFXYZ_PDF_TEXT_TIMEOUT_MS: "90000" },
    });
    if (outcome.kind !== "result") throw new Error(outcome.kind);
    const { names } = outcome.value as { names: string[] };
    // Control: the names are really the child's.
    expect(names).toContain("PDFXYZ_PDF_TEXT_TIMEOUT_MS");
    expect(names.map((n) => n.toUpperCase())).toContain("PATH");
    expect(names.filter((name) => !mayBeInChild(name))).toEqual([]);
    for (const name of secrets) expect(mayBeInChild(name)).toBe(false);
  }, 60_000);
});
