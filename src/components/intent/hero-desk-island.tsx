"use client";

import dynamic from "next/dynamic";
import Link from "next/link";

/**
 * The home desk, in a chunk of its own — still rendered on the server, so
 * its markup, its picker and its task links are in the HTML before any
 * script runs.
 *
 * WHY NOT A PLAIN IMPORT. The build files `next/link`'s client chunks under
 * the HOME page's chunk group, so every page that renders a Link from the
 * server — /workspace and the 404 among them — loads the home page's own
 * chunk (read in their client manifests, 2026-10-10). Whatever the home page
 * bundles there, those pages download. Behind this boundary the desk's code
 * is fetched by the home page alone.
 *
 * IF THE CHUNK DOES NOT DOWNLOAD the desk's place says so, with a link that
 * loads the page again and one to the list of tools; the rest of the page
 * stays. Before 2026-12-23 the failed import was thrown at the whole page,
 * which showed the site's error page instead of the home page
 * (`e2e/lazy-part-failure.spec.ts`). No boundary of its own (a `loading`)
 * could hold the server's desk in place instead: React then writes the desk
 * hidden at the end of the HTML, for a script to move (measured on the build).
 */
export const HeroDeskIsland = dynamic(() =>
  import("./hero-desk").then((mod) => mod.HeroDesk).catch(() => DeskMissing),
);

function DeskMissing() {
  return (
    <p
      role="alert"
      className="border-line bg-panel border p-5 text-sm leading-relaxed"
    >
      The box for your files didn&apos;t load.{" "}
      {/* An empty address is this page: a plain load, with no script. */}
      <a href="" className="font-semibold underline underline-offset-2">
        Try again
      </a>{" "}
      or{" "}
      <Link
        href="/tools"
        className="font-semibold underline underline-offset-2"
      >
        choose a tool
      </Link>
      .
    </p>
  );
}
