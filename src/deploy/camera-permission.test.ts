// @vitest-environment node
/**
 * Scan to PDF's webcam (audit scan-to-pdf#2): the page that captures pages
 * with a computer's camera must be ALLOWED to ask for it, and no other page
 * may. The site-wide Permissions-Policy says `camera=()`, which makes
 * `getUserMedia` fail on every page, the scan page included, before the
 * browser even asks the reader.
 *
 * Read from the header rules exactly as `next build` / `next start` load
 * them, matched as Next matches them (a later rule overrides an earlier one
 * for the same key), for every tool page — the pages that capture are the
 * ones whose runner is Scan to PDF's, DERIVED from the registry, not typed.
 * Every other directive must be the same on the scan page as everywhere
 * else: the override relaxes the camera and nothing more. The served header
 * is also read by `e2e/scan-camera.spec.ts`.
 */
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

describe("the camera is allowed on the scan page and nowhere else", () => {
  it("finds the capturing pages from the registry (health)", () => {
    expect(capturing).toEqual(["scan-to-pdf"]);
    expect(slugs.length).toBeGreaterThan(40);
  });

  it("lets Scan to PDF ask for the camera, on its own origin only", async () => {
    for (const slug of capturing) {
      const policy = await permissionsPolicy(`/tools/${slug}`);
      expect(policy, slug).not.toBeNull();
      expect(directives(policy!).get("camera"), slug).toBe("(self)");
    }
  });

  it("keeps the camera off on every other page", async () => {
    const others = [
      "/",
      "/tools",
      "/privacy",
      ...slugs
        .filter((slug) => !capturing.includes(slug))
        .map((slug) => `/tools/${slug}`),
    ];
    for (const path of others) {
      const policy = await permissionsPolicy(path);
      expect(directives(policy!).get("camera"), path).toBe("()");
    }
  });

  it("changes nothing but the camera on the scan page", async () => {
    const site = directives((await permissionsPolicy("/"))!);
    const scan = directives((await permissionsPolicy("/tools/scan-to-pdf"))!);
    site.delete("camera");
    scan.delete("camera");
    expect([...scan.entries()]).toEqual([...site.entries()]);
    expect(site.get("microphone")).toBe("()");
  });
});
