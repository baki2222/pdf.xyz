// @vitest-environment node
/**
 * Scan to PDF's webcam (audit scan-to-pdf#2): the page that captures pages
 * with a computer's camera must be ALLOWED to ask for it — however the
 * reader arrived there.
 *
 * HISTORY (review of lane w1, 2026-11-29). The first version sent
 * camera=(self) on /tools/scan-to-pdf alone and camera=() everywhere else,
 * and this file held exactly that, per URL. But a Permissions-Policy is
 * fixed when a DOCUMENT loads, and a Next <Link> keeps the first page's
 * document: a visit that began on the home page, a search or a related tool
 * kept camera=() on the scan page, the browser refused without asking, and
 * the page told the reader to change their site settings. The guard checked
 * the header per URL — the wrong set; the reader receives the header of the
 * page their visit STARTED on. So now:
 *
 *  - every page allows the camera on its own origin (any page can be where a
 *    visit to the scan page starts), and nothing else in the policy moves;
 *  - the property the per-page header stood for — no other page asks for
 *    the camera — is held where it lives, in the code: every `getUserMedia`
 *    call in `src/` is Scan to PDF's camera module, DISCOVERED by walking the
 *    tree, not by naming files.
 *
 * Read from the header rules exactly as `next build` / `next start` load
 * them, matched as Next matches them (a later rule overrides an earlier one
 * for the same key). The served header, and an arrival by an in-site link,
 * are driven by `e2e/scan-camera.spec.ts`.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import loadCustomRoutes from "next/dist/lib/load-custom-routes";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { modifyRouteRegex } from "next/dist/lib/redirect-status";
import nextConfig from "../../next.config.mjs";
import { getRunnerKind } from "@/lib/pdf/registry";
import { getAllToolSlugs } from "@/lib/tools";

async function permissionsPolicy(urlPath: string): Promise<string | null> {
  const routes = await loadCustomRoutes({
    ...nextConfig,
    basePath: "",
    trailingSlash: false,
  } as unknown as Parameters<typeof loadCustomRoutes>[0]);
  let value: string | null = null;
  for (const rule of routes.headers) {
    const match = getPathMatch(rule.source, {
      strict: true,
      removeUnnamedParams: true,
      regexModifier: (regex) => modifyRouteRegex(regex),
    });
    if (!match(urlPath)) continue;
    for (const header of rule.headers)
      if (header.key.toLowerCase() === "permissions-policy")
        value = header.value;
  }
  return value;
}

const directives = (policy: string) =>
  new Map(
    policy.split(",").map((part) => {
      const [name, allow] = part.trim().split("=");
      return [name!, allow!] as const;
    }),
  );

const slugs = getAllToolSlugs();
const capturing = slugs.filter((slug) => getRunnerKind(slug) === "scan");
const pages = [
  "/",
  "/tools",
  "/privacy",
  "/guides",
  ...slugs.map((slug) => `/tools/${slug}`),
];

const SRC = path.join(process.cwd(), "src");
function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return /\.tsx?$/.test(entry.name) &&
      !/\.(test|spec)\.tsx?$/.test(entry.name)
      ? [full]
      : [];
  });
}
/** A call, not a mention: `getUserMedia(` (comments may name it freely). */
const CALL = /\bgetUserMedia\s*\(/;
const stripComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");

describe("the camera can be asked for wherever a visit to the scan page starts", () => {
  it("finds the capturing pages from the registry (health)", () => {
    expect(capturing).toEqual(["scan-to-pdf"]);
    expect(slugs.length).toBeGreaterThan(40);
  });

  it("every page allows the camera on its own origin, and only there", async () => {
    for (const urlPath of pages) {
      const policy = await permissionsPolicy(urlPath);
      expect(policy, urlPath).not.toBeNull();
      expect(directives(policy!).get("camera"), urlPath).toBe("(self)");
    }
  });

  it("every page sends the same policy, with the microphone still off", async () => {
    const site = (await permissionsPolicy("/"))!;
    for (const urlPath of pages)
      expect(await permissionsPolicy(urlPath), urlPath).toBe(site);
    expect(directives(site).get("microphone")).toBe("()");
    expect(directives(site).get("display-capture")).toBe("()");
  });

  it("only Scan to PDF's camera code asks for the camera", () => {
    const files = sources(SRC);
    // Health: the whole tree was walked.
    expect(files.length).toBeGreaterThan(300);
    const callers = files
      .filter((f) => CALL.test(stripComments(readFileSync(f, "utf8"))))
      .map((f) => path.relative(SRC, f).split(path.sep).join("/"));
    // Positive control: the call the webcam makes is found.
    expect(callers.length).toBeGreaterThan(0);
    expect(callers).toEqual(["components/tools/runner/scan-runner.tsx"]);
    expect(
      CALL.test(stripComments("// getUserMedia(x)\nconst a = 1;")),
      "a comment is not a call",
    ).toBe(false);
    expect(
      CALL.test(stripComments("await navigator.mediaDevices.getUserMedia({})")),
    ).toBe(true);
  });
});
