import type { Metadata } from "next";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { toolCount, tools } from "@/lib/tools";
import { guides } from "@/lib/guides";
import { Container } from "@/components/ui/container";
import {
  ToolsExplorer,
  type ToolIcons,
} from "@/components/tools/tools-explorer";
import { EarlyFields } from "@/components/tools/early-fields";
import { ToolGlyph } from "@/components/tools/tool-glyph";
import { buildMetadata } from "@/lib/seo";
import { processingSplit } from "@/lib/tools/processing-split";
import { runsChoices, whereItRuns } from "@/lib/tools/where-it-runs";

export const metadata: Metadata = buildMetadata({
  title: "All PDF tools",
  description: `Browse all ${toolCount} free pdf.xyz tools — merge, split, compress, convert, edit, sign, secure, and AI. Filter by category and see where each tool runs.`,
  path: "/tools",
  // Without this the file-convention card is ignored: buildMetadata always sets
  // an explicit openGraph.images, and explicit beats convention.
  imagePath: "/tools/opengraph-image",
});

/**
 * Prerendered. This page used to await `searchParams` to seed the explorer's
 * filter, which made it dynamic: `Cache-Control: private, no-store` and a
 * server render per request for the hub that links every tool. The explorer
 * now applies `?category=` and `?q=` itself after hydration, so the static
 * HTML is the complete, unfiltered catalogue and every old filter URL still
 * works. `pages-static.test.ts` fails if a request-time API returns.
 *
 * "Where it runs" is decided HERE, at build time, from the one partition,
 * and handed to the explorer as slugs (the page offers one of its choices,
 * "keep files on your device", as a checkbox; a `?runs=` link to any other
 * still filters): `processingSplit` derives "uploads"
 * through `@/lib/jobs/capabilities`, which this page's browser bundle does
 * not otherwise carry, and the choices never change between builds. The
 * radios' counts are this partition's (`browser-count-surfaces.test.tsx`
 * renders this page and reads them).
 */
const RUNS = runsChoices(whereItRuns(processingSplit()));

/**
 * Every tool's glyph, drawn here on the server and handed to the explorer,
 * bare, for its card's coloured tile (`ToolCardView`),
 * which renders its cards on the client: the icon registry stays out of this
 * page's bundle, and the glyphs travel as markup in the page instead.
 */
const ICONS: ToolIcons = Object.fromEntries(
  tools.map((tool) => [
    tool.slug,
    <ToolGlyph key={tool.slug} icon={tool.icon} />,
  ]),
);

export default function ToolsPage() {
  return (
    <div className="bg-canvas text-fg py-8 sm:py-16">
      <Container className="flex flex-col gap-6 sm:gap-10">
        {/* A plain heading and one sentence, as on the home page (owner,
            2026-10-23). WAS a "TOOL CATALOG" mono eyebrow over "Every PDF
            tool, one place" and a sentence on whether each tool runs "in
            your browser or on a secure server". */}
        <div className="flex flex-col gap-2 sm:gap-3">
          <h1 className="font-display text-fg text-display-2 font-medium tracking-tight text-balance">
            All PDF tools
          </h1>
          <p className="text-muted max-w-2xl text-base leading-relaxed text-pretty sm:text-lg">
            {toolCount} free tools to merge, compress, convert, edit and sign
            your PDFs. Search for what you need, or pick a category.
          </p>
        </div>
        <EarlyFields />
        <ToolsExplorer runs={RUNS} icons={ICONS} />
        {/* The hub that links every tool also links the guides written for the
            same jobs. The footer's "Guides" item was the only way from here to
            them; `internal-links.test.ts` requires this link in the page's own
            content, where it is read as part of the page, not as site chrome. */}
        <aside
          aria-labelledby="tools-guides"
          className="border-line flex flex-col gap-3 border-t pt-8 sm:flex-row sm:items-end sm:justify-between sm:gap-8"
        >
          <div className="flex max-w-2xl flex-col gap-1.5">
            <h2 id="tools-guides" className="text-fg text-lg font-semibold">
              Not sure which tool you need?
            </h2>
            <p className="text-muted text-sm leading-relaxed">
              {guides.length} step-by-step guides walk through everyday PDF
              jobs. Each names the tool it uses and where that tool runs.
            </p>
          </div>
          <Link
            href="/guides"
            className="group text-accent inline-flex shrink-0 items-center gap-1.5 text-sm font-medium hover:underline"
          >
            Read the guides
            <ArrowRight
              className="size-4 transition-transform group-hover:translate-x-0.5"
              aria-hidden
            />
          </Link>
        </aside>
      </Container>
    </div>
  );
}
