// @vitest-environment node
/**
 * A budget on what a page makes a user download — and the record of a fix that
 * was measured and then NOT shipped.
 *
 * Nothing here measured performance, and a tool page transfers roughly 411 KB
 * gzip against 188 KB for the homepage. Every tool page transferred an
 * IDENTICAL amount, which looked like proof that each one shipped all 28 runners
 * and all 13 worker panels. It is not.
 *
 * WHAT THE MEASUREMENT ACTUALLY SAID
 * Converting every runner and panel to `next/dynamic` — 40 static imports gone,
 * SSR deliberately kept so the pre-hydration dropzone survived — was built and
 * weighed against the unchanged build with one script over both artifacts:
 *
 *     rotate-pdf     411 KB -> 418 KB   (worse)
 *     merge-pdf      411 KB -> 415 KB   (worse)
 *     ocr-pdf        411 KB -> 407 KB
 *     summarize-pdf  411 KB -> 407 KB
 *
 * It made the two most-used client-side tools BIGGER, because `dynamic()` adds
 * per-chunk overhead and the bundler was already hoisting the shared code. The
 * change was reverted. An earlier, sloppier measurement taken against a running
 * dev server had shown "502 -> 448 KB"; it was not controlled, and it was wrong.
 *
 * WHERE THE WEIGHT ACTUALLY IS — the chunk list for `/tools/rotate-pdf`:
 *
 *     412 KB  1558-*.js        <- shared vendor (pdf-lib)
 *     217 KB  3994-*.js        <- shared vendor
 *     195 KB  21d093b1-*.js    <- React
 *     131 KB  483-*.js
 *     110 KB  polyfills-*.js
 *      ...    13 more chunks, all small
 *
 * Two chunks are half the page. Per-tool code lives in the small ones, so no
 * amount of splitting the dispatchers can reach it. The real lever is loading
 * pdf-lib when a file is PICKED rather than when the page loads — a much larger
 * change, not attempted here.
 *
 * THE LEVER WAS PULLED — 2026-08-09, measured with `pnpm weigh:pages` over both
 * artifacts:
 *
 *     every tool page   1185 KB -> 774 KB   (-411 KB, the pdf-lib chunk)
 *     homepage           598 KB -> 598 KB   (unchanged)
 *
 * Not by splitting runners (see above — measured worse) but by one dynamic
 * boundary exactly on pdf-lib itself (`src/lib/pdf/pdf-lib.ts`): every op
 * module takes the engine through `loadPdfLib()` at call time, type imports
 * stay static and erase, and the Dropzone warms the chunk the moment files
 * arrive. The two class-heavy modules (`forms`, `extract-images`) flip the
 * boundary instead: their runners import them dynamically in handlers. The
 * budgets below were tightened to sit just above the NEW weight, so the old
 * weight coming back — one careless static `import { PDFDocument }` anywhere
 * a page reaches — fails this suite rather than shipping unnoticed.
 *
 * THE SPLIT, RE-MEASURED — 2026-10-09, and at today's weight it IS the lever.
 * The 411 -> 418 above was measured while pdf-lib rode every tool page and the
 * bundler hoisted the runners' shared code into it. By 2026-10-09 pdf-lib sat
 * behind its own boundary and the route chunk `app/tools/[slug]/page-*.js` had
 * grown to 539 KB raw: all 27 runners and all 13 worker panels, on every tool
 * page — Rotate's first load carried the Translate panel. Each runner and panel
 * became a `next/dynamic` loader (`tool-runner.tsx`, `worker-panels.tsx`), SSR
 * kept on, and both builds (main f2b3db8b, and the split) were weighed with
 * `pnpm weigh:pages`, raw KB / gz KB:
 *
 *     row                        before         after          delta
 *     homepage                    635 / 202.6    636 / 203.4     +1 / +0.8
 *     rotate-pdf (client-side)   1239 / 371.1    774 / 250.5   -465 / -120.6
 *     merge-pdf (client-side)    1239 / 371.1    767 / 247.2   -472 / -123.9
 *     ocr-pdf (worker)           1239 / 371.1    779 / 250.5   -460 / -120.6
 *     summarize-pdf (AI)         1239 / 371.1    787 / 256.0   -452 / -115.1
 *     pdf-to-jpg (pdfjs)         1239 / 371.1    772 / 249.9   -467 / -121.2
 *     pdf-to-text (pdfjs)        1239 / 371.1    768 / 248.1   -471 / -123.0
 *     guide (merge)               625 / 198.5    627 / 199.3     +2 / +0.8
 *     404                         635 / 202.6    636 / 203.4     +1 / +0.8
 *     tools explorer              675 / 214.2    676 / 215.0     +1 / +0.8
 *     workspace                   732 / 234.0    734 / 234.6     +2 / +0.6
 *
 * Across all 50 tool pages: 1,239 / 371.1 each before; 765-815 raw and
 * 246.9-268.0 gz after (lightest split-pdf, heaviest markdown-to-pdf). The
 * +1-2 KB on every other page is real, and it is the price: webpack's runtime
 * (`webpack-*.js`, loaded by every page) carries the id -> file map of every
 * async chunk, 4,192 -> 5,508 bytes for the ~40 new ones. The server HTML did
 * not change on any of the 89 pages — identical markup once scripts, links
 * and React's useId values are set aside (the loader adds a tree level, so
 * the generated ids differ). WHICH panel a page carries is held by
 * `own-panel-first-load.test.ts`; this file holds how much.
 *
 * So this file measures and bounds. It does not claim the current weight is
 * good; it stops it getting worse without someone noticing, which is the thing
 * that was missing.
 *
 * TWO UNITS since 2026-10-09. `kb` is UNCOMPRESSED bytes on disk — roughly 3x
 * transfer size, fine for a regression budget, wrong as a user-facing figure;
 * do not quote it as page weight. `gzKb` is gzip -9 of each unique chunk,
 * summed — close to what a browser transfers, and the unit the redesign's
 * growth allowances are written in. Both come from the one weigher
 * (scripts/page-weight.ts), whose gz figure `page-weight.test.ts` holds to a
 * sum it computes itself. The chunk list comes from the prerendered HTML
 * `next build` writes, i.e. exactly what a browser would fetch; verified
 * against `curl` on the running server, which reported the same 18 and 12
 * chunks.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DESK_ISLAND_MARKER } from "@/components/intent/desk-island-chunk";
import { tools } from "@/lib/tools";
import {
  chunkFiles,
  chunkUrls,
  prerenderedPages,
  weighPage,
} from "../../scripts/page-weight";

const NEXT_DIR = path.join(process.cwd(), ".next");
const APP_DIR = path.join(NEXT_DIR, "server", "app");

// The weigher, the chunk reader and the page walk all live in
// scripts/page-weight.ts, shared with `pnpm weigh:pages` (the table a budget
// change is argued from; see the last test below) and with the lazy-chunk
// guard. Its history — the percent-encoded `[slug]` chunk that once weighed
// zero, and the miss that is now fatal — is documented there.
const weigh = (html: string) => weighPage(NEXT_DIR, html);
const chunkList = (html: string) => chunkUrls(NEXT_DIR, html);

/**
 * Budgets sit just above what the current build produces, so they fail on a real
 * regression rather than on noise. Raising one is a decision, not a fix: say in
 * the same diff what got heavier and why it has to load up front.
 *
 * RE-ANCHORED 2026-08-21, and NOTHING GOT HEAVIER -- the weigher started telling
 * the truth. `weigh()` did `existsSync` on a percent-encoded path, so the
 * `/tools/%5Bslug%5D/page-*.js` chunk -- the LARGEST on every tool page -- was
 * counted in `chunks` and contributed ZERO bytes. Measured on the same build,
 * before and after the one-line decode:
 *
 *     tool pages   774 KB reported  ->  1,156 KB actual   (382 KB invisible)
 *     homepage     unaffected (not a dynamic route)
 *
 * So the 850 KB figure was never a 850 KB budget; it was "850 KB minus the
 * biggest chunk", and the pages had been over it the whole time with nothing
 * able to say so. The new figure is the true measurement plus the same small
 * margin the old one had. A future raise is still a decision that must name
 * what grew -- this one names an instrument that was wrong.
 *
 * GZ CEILINGS ADDED 2026-10-09, re-anchored to a measurement rather than to the
 * plan. The redesign spec (G.1) budgeted in gzip — home 191.6 -> 200.0, tool
 * pages 302.4 -> 312.5 — from a one-off measurement nothing could re-run.
 * Weighed with the shared weigher on the build of 6337f4ed (the redesign's
 * branch point), every one of its baselines was stale:
 *
 *     page            planned gz   measured gz   ceiling = measured + allowance
 *     homepage           191.6        202.6         210.6  (+8)
 *     tool pages         302.4        371.2         381.2  (+10)
 *     guide              188.3        198.5         203.5  (+5)
 *     404                191.6        202.6         206.6  (+4)
 *     /tools               --         214.2         219.2  (+5)
 *     /workspace           --         234.0         238.0  (+4)
 *
 * The allowance is the redesign's whole growth programme for that page, not
 * per change; each package prints `pnpm weigh:pages` before and after and
 * names what grew. The plan's ceilings would have failed the day they landed
 * (371.2 > 312.5), and loosening them to fit would have been a budget chosen
 * to pass. The raw ceilings did NOT move: 675 / 1,280 / 665 already sit about
 * 40 KB over measured, and resetting them to the plan's 700 / 1,100 / 700
 * would fail the tool pages and re-open the margin the 40 KB catalogue leak
 * hid in. The 404, /tools and /workspace are new rows (raw: measured + ~40):
 * the 404 was in no budget, and /tools and /workspace were wrongly believed
 * not to be prerendered.
 *
 * The tool-page rows were RE-ANCHORED on 2026-10-09 to the build with every
 * panel split into its own chunk — raw and gz each measured + the same margin
 * (+40 raw, +10 gz), see the rows — and joined by a derived ceiling over all
 * 50 tool pages, which stopped weighing the same that day.
 *
 * EVERY ROW RE-MEASURED 2026-10-10, on the merge of main 552bed45 (#173 the
 * fallback faces, #175 the split) into design batch B 9b4affd4 (WP-04, -05,
 * -06). One weigher over four builds, raw KB / gz KB — base is the merge base
 * 1634c61a, where batch B left batch A:
 *
 *     row             base          main          batch B       merged
 *     homepage        635 / 202.5   636 / 203.3   649 / 207.1   650 / 207.9
 *     rotate-pdf     1239 / 371.3   777 / 251.3  1240 / 371.9   765 / 246.6
 *     ocr-pdf        1239 / 371.3   780 / 250.8  1240 / 371.9   773 / 247.4
 *     summarize-pdf  1239 / 371.3   788 / 256.2  1240 / 371.9   782 / 253.1
 *     guide           625 / 198.4   626 / 199.1   626 / 198.8   628 / 199.6
 *     404             635 / 202.5   636 / 203.3   630 / 200.1   632 / 200.9
 *     /tools          685 / 217.1   686 / 218.0   691 / 219.2   692 / 220.5
 *     /workspace      735 / 234.7   737 / 235.3   742 / 236.6   745 / 237.5
 *
 * (main and batch B weighed again 2026-10-10 — a fresh build of main, batch
 * B's review build — with the same figures; base as first measured.) Against
 * main + batch B - base, the homepage, guide and 404 are within 0.1 gz.
 * /tools and /workspace are +0.4 and +0.3: the webpack runtime's chunk map
 * lists both sides' async chunks (3.2 gz, against main's 3.0 and batch B's
 * 2.4), and their route code regrouped into one more shared chunk
 * (3889-*.js) — chunking, not duplication (below). The tool rows are 3.7-5.3
 * gz lighter (the weigher's other three tool pages 5.5-5.8): WP-06 took
 * WorkerPreview, the NotifyMe it rendered and the upload zone off the tool
 * route, which, split, no longer hides in a chunk every tool page loaded
 * anyway; and the tool route now shares one copy of the telemetry client,
 * the Button and cn() with the layout and the error boundary, where main's
 * route chunk carried its own (rotate-pdf's first load: 15 duplicated
 * modules, 15.9 KB raw, in main; 13, 10.7 KB, merged).
 *
 * THE MERGE FIRST WEIGHED 1.9-2.0 gz MORE on every non-tool row (656 / 209.9
 * home, 633 / 201.6 guide, 637 / 202.9 404, 697 / 222.4 /tools, 750 / 239.4
 * /workspace; tool rows +1.6), and the /tools and /workspace ceilings were
 * raised to fit. The excess was DUPLICATED bytes: the root layout's chunk
 * carried its own copies of lucide's icon base, cn(), the Button and the
 * telemetry client (5.3 KB raw), which 4032-*.js — loaded by every page —
 * also carried. Neither parent did. The cause was a chunk set no module had
 * (the layout + the error boundary + the tool route), and the fix was in the
 * import graph (global-error.tsx imports the reporter, not the barrel;
 * error.tsx no longer imports Container): -2.0 gz on the homepage, guide and
 * 404, -1.9 on /tools and /workspace, -1.6 on every weighed tool page. Why
 * webpack did it, and the guard that holds the layout to the parents' one
 * duplicated module, are in src/deploy/first-load-duplicates.test.ts.
 *
 * What the merge did to each ceiling is said on its row.
 *
 * WP-07, 2026-10-10 (design batch C, drop and paste anywhere), as
 * RE-REPAIRED after its second review. One weigher over four builds —
 * 8fd8048a (the package's base), 8655040d (first merged), c887e15c (the
 * first repair) and this one — gz KB, with raw KB for the last:
 *
 *     row             base    first    repair   now     raw now  vs base
 *     homepage        207.9   211.2    210.6    209.5     652     +1.6
 *     rotate-pdf      246.6   250.9    250.5    248.7     771     +2.1
 *     merge-pdf       243.1   247.1    246.7    245.1     764     +2.0
 *     ocr-pdf         247.4   251.4    251.4    249.6     779     +2.1
 *     summarize-pdf   253.1   257.1    257.1    255.2     787     +2.1
 *     pdf-to-jpg      245.5   249.9    249.4    247.6     768     +2.1
 *     pdf-to-text     243.8   248.2    247.7    245.9     764     +2.1
 *     guide           199.6   205.3    201.5    201.5     633     +1.9
 *     404             200.9   202.5    202.4    202.4     635     +1.5
 *     /tools          220.5   221.5    222.0    222.0     696     +1.5
 *     /workspace      237.5   241.6    241.2    239.6     750     +2.2
 *
 * WHAT WP-07 SPENDS, against G.1's allocations (exact bytes, this build):
 *  - THE LAYOUT, every page: the root layout's chunk 7,071 -> 8,503 B gz
 *    (+1.40 KB of the layout's +2.5), all of it `DropLayer`: the
 *    listeners, accepting the drag, routing a turn after the registry
 *    arrives. What it draws and where files go are chunks fetched on idle
 *    or with a file, which the webpack runtime's map lists (3,296 ->
 *    3,407 B gz, +0.11: the chunks WP-07 fetches later). Layout and map,
 *    +1.51, are the whole of the 404's and /tools' growth (+1.5 each).
 *  - THE TOOL PAGES, beyond the layout: 0.73 (rotate), 0.73 (ocr), 0.73
 *    (summarize), 0.62-0.73 on the other weighed tool pages — WP-07's 0.8
 *    is G.1's allocation; the repair before this spent 2.4-2.5. The sheet
 *    (`DropSheet`, now folded by the bundler into the runner kit's scope),
 *    its box and face, and `useDropBox` against the old Dropzone's body;
 *    the runtime's map; `ChosenFileTarget`'s lazy wrapper on worker pages
 *    (+0.1). What it took to get there, each measured on its own build:
 *    the sheet's drag states, claim and registration became a DOM engine
 *    in the registry's chunk (`@/lib/intent/drop-engine`, -0.8 gz); the
 *    open editor's and the chosen file's "replace" targets load with the
 *    first file (`@/components/tools/replace-boxes`, -0.1 each); the
 *    tool's name comes from the page (`data-tool-name`), not a client
 *    context (-0.1); the desk variant left the tool pages' sheet
 *    (`drop-desk.tsx`, -0.3), and with the guide's desk on it too, the
 *    sheet is the runner kit's alone and is concatenated into it (-0.04);
 *    the pre-hydration pick is adopted by the box, not an effect per
 *    picker (-0.04).
 *  - THE HOMEPAGE, beyond the layout: 0.17 (the map's 0.11 among it) —
 *    of the +8 allowance, 0.2 was left after the layout's 2.5 (WP-05 4.6,
 *    main 0.8). The ticket dialog reuses the desk's ticket and sheet, so
 *    webpack keeps what they share in a chunk of its own beside the island
 *    (two files, 4,202 + 2,991 B gz on this build; on the build that first
 *    split them, one file instead of two was 0.65 lighter — the cost of the
 *    reuse); what paid for it is the desk no longer carrying the sheet's
 *    face: its box is a module of its own (`drop-sheet-box.ts`, -0.5).
 *  - THE GUIDE: the desk loads after the page (`GuideDeskSlot`), +0.5
 *    beyond the layout.
 *  - /WORKSPACE: the drop panel as the page's target, +0.77 beyond the
 *    layout (the map's 0.11 among it).
 *
 * WP-08, 2026-10-10 (design batch C, every ending is a fork). One weigher
 * over two builds: 59d726fd (the package's base, WP-07's last commit; the
 * same figures WP-07 recorded above) and the package's final build. gz KB,
 * exact, with raw KB:
 *
 *     row             base     now      delta   raw base -> now
 *     homepage        209.46   209.63   +0.17    652 -> 653
 *     rotate-pdf      248.72   251.76   +3.04    771 -> 779
 *     merge-pdf       245.10   248.72   +3.62    764 -> 773
 *     ocr-pdf         249.57   252.25   +2.68    779 -> 787
 *     summarize-pdf   255.24   257.86   +2.62    787 -> 795
 *     pdf-to-jpg      247.6    250.98   +3.4     768 -> 777
 *     pdf-to-text     245.9    249.02   +3.1     764 -> 773
 *     guide           201.5    201.71   +0.2     633 -> 633
 *     404             202.4    202.61   +0.2     635 -> 636
 *     /tools          222.00   221.88   -0.12    696 -> 697
 *     /workspace      239.6    239.54   -0.1     750 -> 751
 *
 * WHAT WP-08 SPENDS, chunk by chunk (base -> now, B gz):
 *  - EVERY PAGE, +181: the root layout 8,503 -> 8,589 (+86: the consent
 *    banner publishing its height as `--sf-bottom-inset`, so a docked Run
 *    bar sits above it); the webpack runtime's map 3,407 -> 3,472 (+65:
 *    89 -> 94 on-demand chunks — the result's ending, fetched when a run
 *    starts, and the runner chunks regrouped around the new shared kit);
 *    the telemetry chunk 2,160 -> 2,190 (+30: the `encrypted-input` and
 *    `unreadable-input` reasons the spec adds, E.13).
 *  - THE TOOL PAGES, beyond that, +2.5 to +3.4 (WP-08's G.1 allocation is
 *    4.5): the runner kit's result (the receipt's slot and its loader,
 *    Back to adjust, `NO_ADJUST`/`NO_OUTPUT`), `ErrorNote`'s remedy and
 *    `@/lib/pdf/remedies`, `RunButton`'s progress line, `RunEnding`, the
 *    run outputs (`@/lib/intent/run-output`), the Run bar, the unsaved
 *    guard on seven editors, the hand-off reporting its trail; and on the
 *    route, `ToolRunProvider` and `TicketRail` (the route chunk itself
 *    went 5,602 -> 4,960 as its runner-side code regrouped). Worker pages
 *    carry the kit and the route as before, so they pay it too (+2.6-2.7)
 *    though only Compress's worker card uses its ending yet (WP-10).
 *  - NOT FIRST LOAD: the receipt (`OutputFacts`, its page count) and
 *    Continue with (`launchWithFiles` and the hand-off store with it) are
 *    one on-demand chunk (12 KB raw), `lazy-chunks.test.ts` holds it there.
 *  - /TOOLS and /WORKSPACE got LIGHTER (-0.1) though they pay the +0.18
 *    every page pays: their route code regrouped into fewer chunks.
 *
 * THE HOMEPAGE could not take it: the every-page +0.18 is the layout's
 * +0.09 (inside the layout's allowance) and +0.09 that is not (the map and
 * the reasons), and the row had 0.04 to spare (WP-07, below). G.1 gave
 * WP-08 4.5 on the tool pages and nothing on the homepage — written before
 * anyone had a measured cost for a lazy chunk's map entry. So WP-08 pays
 * for it FROM ITS OWN allocation: the homepage ceiling is raised 0.1 and
 * the three tool-page ceilings each LOWERED 0.1, the programme's total
 * allowance unchanged. On the rows.
 *
 * WP-08 REPAIR, 2026-10-11 (after the package's review). One weigher over
 * two builds: 50b2a243 (the figures above) and the repair's final build.
 * gz KB, exact, with raw KB:
 *
 *     row             before   now      delta   raw before -> now
 *     homepage        209.63   209.64   +0.01    653 -> 653
 *     rotate-pdf      251.76   252.06   +0.30    779 -> 780
 *     merge-pdf       248.72   249.02   +0.30    773 -> 774
 *     ocr-pdf         252.25   252.54   +0.29    787 -> 787
 *     summarize-pdf   257.86   258.15   +0.29    795 -> 796
 *     pdf-to-jpg      250.98   251.28   +0.30    777 -> 778
 *     pdf-to-text     249.02   249.32   +0.30    773 -> 774
 *     guide, 404, /tools, /workspace: unchanged (±0.01)
 *
 * WHAT THE REPAIR SPENDS, on the tool pages only (the runner kit and the
 * route are theirs): a finished run waits for its ending before it is
 * drawn (`endingReady`) and a result that outwaits it draws the ending
 * under Download; a worker panel's result card says why nothing follows
 * (`NO_CONTINUE`, read from the job the page now gives worker panels too);
 * the tool-run context counts "Bringing your files over…" so the job's row
 * is held from that frame (`useBringingFiles`, `TicketRail`'s slot). The
 * receipt's one-statement count, its stacked states, the mismatch part
 * and Continue with's size rules are all in the on-demand ending chunk,
 * not here. No ceiling changes: what is still to come fits under each
 * tool row with 1.2 / 1.5 / 1.6 to spare (was 1.5 / 1.8 / 1.9).
 *
 * WP-08 SECOND REPAIR, 2026-10-11 (the re-review: Compress PDF's CLS after
 * a pick). Same weigher, 4de768a2's build against the repair's: every row
 * above ±0 to the byte, the runner kit unchanged. Compress PDF, which no
 * row names (held by `EVERY_TOOL_PAGE`), 822,194 -> 822,877 bytes raw
 * (+683) and 263,237 -> 263,566 gz (+329): its stage held from the frame a
 * file arrives (`stageHoldPx`) and the ending fetched then, both in its
 * own runner's chunk.
 *
 * THE FIRST SCREEN, 2026-10-11 (page CLS after a pick held at eight sizes,
 * on every tool with an ending). Same weigher, 06ecd2da's build against
 * this one's, every tool page: +570 B raw / +223 B gz of script — the
 * runner stage's hold from a Run press (`stage-hold`, in the shared runner
 * kit). Compress PDF +210 / +35 in all: the same, less its own stage hold.
 * Every other page ±0 raw (-1 to -5 B gz: chunk names in the runtime).
 * The first screen's and the stage's rules are stylesheet, which this
 * weigher does not count.
 *
 * MAIN (#179) INTO BATCH C, AND ITS REVIEW'S REPAIRS, 2026-10-17. One
 * weigher over four builds, gz KB exact (raw KB):
 *
 *     row             36702d2c   main b94c1882   merge 94dc2b22   now
 *     rotate-pdf      252.36     246.70          252.40           252.53 (782)
 *     summarize-pdf   258.89     255.03          260.30           258.38 (797)
 *     compress-pdf    257.50     251.95          257.54           257.81 (805)
 *
 * Main's PowerPoint work added +1.4 to summarize-pdf (253.6 at the merge
 * base): `OfficeExportCoverageNotice` grew, and it shared a module with the
 * next-step link Summarize, PDF structure and table extraction import, so
 * webpack shipped it to all three. Merged, the AI row read "needs 3.17,
 * has 2.70" — red before any repair. The repairs cost +0.16 on every tool
 * page (the stage hold's fold and click/key rules, in the runner kit's
 * chunk: 9,741 -> 9,900 B gz) and +0.27 on Compress PDF (its no-saving
 * ending). Recovered by moving the coverage notice to a module of its own
 * (`office-export-coverage.tsx`): summarize-pdf 260.46 -> 258.38. No
 * ceiling changes.
 *
 * PR #180'S REVIEW REPAIRS, 2026-10-17. Same weigher, c7abb986's build
 * against the repairs', gz KB exact (raw KB):
 *
 *     row             before   now      delta
 *     rotate-pdf      252.53   253.32   +0.79   (782 -> 784)
 *     merge-pdf       249.48   250.33   +0.85
 *     ocr-pdf         253.08   253.93   +0.85
 *     summarize-pdf   258.38   259.25   +0.87   (797 -> 799)
 *     compress-pdf    257.81   259.32   +1.51   (805 -> 808)
 *     homepage, /tools, /workspace: unchanged (±0.03)
 *
 * On rotate-pdf, chunk by chunk (B gz): the runner kit's 9,900 -> 10,372
 * (+472: a result not yet downloaded registered for a paste's question,
 * focus moved to the file a hand-off carried, scroll keys read as the
 * wheel) and the route's 5,108 -> 5,505 (+397: the job row read from the
 * address before the first paint); the on-demand chunks regrouped, -58.
 * `@/lib/intent/unsaved` now loads with every runner (`downloadBlob` keeps
 * a result). No ceiling changes; every row still takes what is to come.
 *
 * ...AND THE RE-REVIEW'S, the same day: rotate-pdf had 0.01 KB gz left,
 * and its modifier keys alone read "needs 3.17, has 3.17". Recovered by
 * the job row reading its address without `@/lib/handoff/url` (which
 * carried the id module, crypto and all, into the route's chunk), with
 * every worker card's result registered and a Continue row no longer a
 * keep — both shorter, not longer. rotate-pdf 253.32 -> 253.26, merge-pdf
 * 250.33 -> 250.27, ocr-pdf 253.93 -> 253.64, summarize-pdf 259.25 ->
 * 258.95, compress-pdf 259.32 -> 259.26; homepage, /tools, /workspace ±0.
 *
 * WHAT IS STILL TO COME is held against every row by the test after
 * `BUDGETS`, with no shortfall recorded anywhere: a row that cannot take it
 * fails. The one row the layout's remaining growth could not reach was
 * /tools, from before WP-07 until the first-load duplicates went on
 * 2026-10-20 — `LAYOUT_CANNOT_REACH` keeps that history and holds any
 * future entry the same way.
 */
/**
 * Every tool page, not three of them. Until 2026-10-09 all 50 loaded the same
 * chunks, so three rows spoke for the rest; with each panel its own chunk they
 * range 765-815 KB raw / 246.9-268.0 gz, and a heavy runner on a page no row
 * names would grow unseen. Heaviest measured (markdown-to-pdf, 815 / 268.0) +
 * the same carried-over margin (+40 raw, +10 gz).
 *
 * RE-MEASURED 2026-10-10 on the merged build (see above): 756-811 raw /
 * 242.6-266.1 gz, lightest split-pdf, heaviest still markdown-to-pdf at
 * 811 / 266.1 (main 552bed45: 768-818 / 247.7-268.8). Same rule, same margin:
 * 855 / 278.0 -> 851 / 276.1. (The merge's first build, with the layout's
 * duplicated copies, measured 816 / 267.8 here and the row went to
 * 856 / 277.8; the copies are gone, so that figure would hand them out.)
 */
/*
 * LOWERED 2026-10-29 — the first-load wave (perf/first-load-wave2), and
 * something got LIGHTER on every page. main 08f18f87 (after #222 and #223)
 * and the wave merged onto it, both built and weighed with the shared
 * weigher, raw KB / gz KB:
 *
 *     row             before         after          delta          ceiling (was)
 *     homepage        652 / 207.74   618 / 196.68   -34 / -11.06   641 / 199.6  (675 / 210.7)
 *     rotate-pdf      784 / 252.59   702 / 225.92   -82 / -26.67   723 / 229.8  (805 / 256.5)
 *     ocr-pdf         796 / 256.45   714 / 229.74   -82 / -26.71   731 / 230.7  (813 / 257.3)
 *     summarize-pdf   803 / 260.68   721 / 234.01   -82 / -26.67   740 / 236.3  (822 / 263.0)
 *     guide (merge)   633 / 200.11   602 / 189.98   -31 / -10.13   634 / 193.3  (665 / 203.5)
 *     404             636 / 201.23   602 / 190.17   -34 / -11.06   641 / 195.5  (675 / 206.6)
 *     /tools          689 / 218.16   652 / 205.63   -37 / -12.53   678 / 209.6  (715 / 222.2)
 *     /workspace      746 / 236.41   712 / 224.68   -34 / -11.72   738 / 229.2  (772 / 241.0)
 *     /status         711 / 225.67   680 / 215.54   -31 / -10.13   714 / 221.8  (745 / 232.0)
 *     all 50 tools    774-819 / 247.87-265.16  ->  695-736 / 222.01-239.21,
 *                     every one -77..-85 raw / -25.19..-28.29 gz
 *
 * What left, by module, measured from webpack's chunk graph on the build:
 *   every page   tailwind-merge (~8.5 gz): `cn()` is clsx now, and the 14
 *                override sites it resolved are written without the
 *                override (src/tests/class-conflicts.ts); Next's
 *                web-vitals library (~2.7 gz), which the layout imported
 *                to mount only with telemetry on (web-vitals-lazy.tsx).
 *   tool pages   the tool catalogue (~6.6 gz + the modules it carried): the
 *                hand-off, ticket-rail and remedy code read the five fields
 *                they need from `@/lib/tools/directory` (generated, tested
 *                against the catalogue); page copying and its structure walk
 *                (~9.5 gz) behind `engine.ts`'s call-time import, and the
 *                engine itself off the worker pages (`engine-errors.ts`,
 *                `rotation.ts`); the thumbnail, cover, raster and grayscale
 *                renderers (~2.3-2.7 gz) imported when a file arrives; the
 *                range parser and file helpers off the route chunk
 *                (`raster-format.ts`); Split's modes with the document.
 *
 * Each ceiling came down by exactly its row's saving (gz floored to the
 * tenth), so every row keeps the headroom it had — none of the ~11-27 KB gz
 * freed is handed out, and what the redesign still has to add (the test
 * after BUDGETS) is held against the same room as before. The tool rows'
 * old ceilings would have let a page regain the whole catalogue and
 * tailwind-merge unseen.
 *
 * ONE ROW IS NOT ITS SAVING: ocr-pdf. By the rule it would be 230.5, which
 * leaves 0.76 gz against the 0.86 still to come there (WP-12 0.3, the
 * unallocated 0.4, the layout's 0.17) and fails the test after BUDGETS.
 * The 0.1 is not this wave's: #223's shared slot upload (8146-*.js, 2.5 KB
 * gz with the stage helpers it shares, on every worker page) and #222 took
 * ocr-pdf 255.38 -> 256.45 on main, which left main itself 0.85 against
 * the same 0.86. 230.7 is the lowest tenth that takes what is to come —
 * 26.6 under main's 257.3 — and recovering the 0.1 is the owner's call
 * (the shared upload is the obvious candidate: it only runs on a pick).
 * It was taken: 2026-10-30, below.
 *
 * EVERY_TOOL_PAGE by the same rule, the smallest saving across the 50
 * (-77 raw, header-footer; -25.19 gz, watermark-pdf): 851 / 276.1 ->
 * 774 / 250.9, over a heaviest of 736 / 239.21 (edit-pdf).
 *
 * The polyfills chunk (110 KB raw, 38.6 gz) is still in every row: the
 * weigher counts every chunk the HTML names, and this one is `noModule`,
 * so no browser that runs this app downloads it (a local `next start`
 * measured 165 KB of JS transferred for the homepage against 196.6 here).
 * That is a fact about the unit, not a saving, and nothing here claims it.
 */
/*
 * LOWERED 2026-10-30 — the worker run on demand (perf/lazy-slot-upload), and
 * something got LIGHTER on every worker page. main 4bd2dc86 and the branch,
 * both built and weighed with the shared weigher, raw KB / gz KB (exact):
 *
 *     row             before          after           delta          ceiling (was)
 *     ocr-pdf         714 / 229.914   710 / 227.751   -4 / -2.163    727 / 228.7  (731 / 230.7)
 *     summarize-pdf   722 / 234.328   710 / 229.195   -12 / -5.133   728 / 231.2  (740 / 236.3)
 *     /status         680 / 215.554   675 / 213.416   -5 / -2.138    709 / 219.7  (714 / 221.8)
 *     rotate-pdf, homepage, guide, 404, /tools, /workspace: ±0.002 (the
 *     webpack runtime maps two more async chunks), unchanged
 *     all 50 tools    every worker page -2.13..-5.13 gz (ai-extract and
 *                     summarize -5.13, compress -2.48, translate -2.67, the
 *                     rest -2.13..-2.17); every client-side page ±0.002
 *
 * What left: #223's shared chunk (8146-*.js, 2,528 B gz) — the slot upload,
 * the poll, the error reader — is `@/lib/workers/job-run` now, reached only
 * through `job-run-lazy.ts` (a chosen file warms it; a run awaits it), and
 * held off every page's first load by `lazy-chunks.test.ts`. The stage
 * helpers it shared stay with the panels that draw them. On Summarize and AI
 * Extract the text module goes too (~3 gz), behind `@/lib/pdf/text-lazy`:
 * its preflight and its count read text only once Run is pressed.
 *
 * Each ceiling came down by its row's saving (raw by the weigher's KB, gz
 * floored to the tenth), as on 2026-10-29 — except ocr-pdf again, and in
 * the other direction from before. By that rule it would be 228.6, which
 * leaves 0.849 against the 0.858 still to come (WP-12 0.3, the unallocated
 * 0.4, the layout's 0.158) and fails the test after BUDGETS by 0.009: main
 * grew 0.17 on that page after the wave (229.74 -> 229.91, #224-#227), and
 * on this machine main itself measured 0.786 left at 230.7 — 0.07 short of
 * what is to come. 228.7 is the lowest tenth that takes it, 2.0 under
 * 230.7. #223's chunk, the wave's "obvious candidate", is off the page;
 * what keeps this row 0.1 above its saving now is main's growth since the
 * wave, not the upload.
 *
 * EVERY_TOOL_PAGE is unchanged: by the same rule it falls by the smallest
 * saving across the 50, and the client-side pages saved nothing.
 */
const EVERY_TOOL_PAGE = { kb: 774, gzKb: 250.9 } as const;
/**
 * NEXT 16.3.6 -> 16.4.5 (2026-11-05): framework runtime, not the redesign's
 * spend. Each row's gz ceiling below rises by exactly what the upgrade added
 * to that page, so every row keeps the headroom it had and G.1's allocations
 * (`TOOL_PAGES_TO_COME`, the layout's) are untouched. The upgrade is a
 * security floor (two critical RCEs only 16.4.1 fixes, held by
 * dependency-floors.test.ts), so "recover the weight" is not available: the
 * weight is Next's.
 *
 * Measured gzip -9 over each page's first load (the weigher's per-chunk sum,
 * in bytes), main c25058fe -> the branch, both built on one machine from an
 * empty .next. On tools/ocr-pdf it is two shared vendor chunks, +2,329 B and
 * +760 B; every chunk of ours moved by under 60 B either way. The raw ceilings
 * are unchanged (+3 to +4 KB raw, inside their margins), and so is
 * EVERY_TOOL_PAGE, which the other tool pages still fit under.
 */
const NEXT_16_4_5_BYTES = {
  "index.html": 3006,
  "tools/rotate-pdf.html": 3008,
  "tools/ocr-pdf.html": 3079,
  "tools/summarize-pdf.html": 3007,
  "guides/how-to-merge-pdf-files.html": 3024,
  "_not-found.html": 3027,
  "tools.html": 3017,
  "workspace.html": 3104,
  "status.html": 2732,
} as const;
/** `gzKb` plus what Next 16.4.5 added to `html`, rounded UP to 0.01 KB. */
const withNext1645 = (
  gzKb: number,
  html: keyof typeof NEXT_16_4_5_BYTES,
): number => Math.ceil((gzKb + NEXT_16_4_5_BYTES[html] / 1024) * 100) / 100;
const BUDGETS = [
  // TIGHTENED 700 -> 675 on 2026-10-08: the homepage weighs 635 KB once the
  // catalogue left it (b9ccf092). Same +40 KB margin as the tool pages; under
  // 700 the 40 KB catalogue leak fitted unnoticed, under 675 it cannot.
  //
  // MERGED 2026-10-10: 650 / 207.9, so 5.3 of the +8 gz allowance is spent
  // (202.6 -> 207.9) — batch B +4.6 (the desk and ticket +3.7 of it, WP-05),
  // main +0.8 (the split's runtime map, top of this file), -0.1 rounding.
  // Both ceilings unchanged: the allowance was never raised, and 2.7 gz of it
  // is left. (The merge's first build spent 7.3, 2.0 of it the layout's
  // duplicated copies — fixed, above the rows.)
  //
  // WP-07 raised this 210.6 -> 211.4 (211.2 measured, +3.3); its first
  // repair put it back at 210.6 with 210.56 measured, which left the rest
  // of the layout's allowance no room. Re-repaired: 209.5 measured
  // (209.46), +1.6 — the drop layer and the runtime's map (+1.51), the
  // desk's share of the ticket dialog's reuse, paid for by the desk dropping
  // the sheet's face (+0.06), itemised above the rows. Unchanged ceiling,
  // with room for the rest of the layout's allowance (the test after
  // `BUDGETS`: 0.04 to spare).
  //
  // RAISED 210.6 -> 210.7 by WP-08, paid from WP-08's own tool-page
  // allocation (the three tool rows below each lowered 0.1): 209.63
  // measured, +0.17 — the layout +0.09 and the map and telemetry reasons
  // +0.09 that every page pays (above the rows). With the layout's
  // remainder (1.02) still to come it has 0.05 to spare.
  //
  // LOWERED 675 / 210.7 -> 641 / 199.6 on 2026-10-29 (the wave, above).
  {
    name: "homepage",
    html: "index.html",
    kb: 641,
    gzKb: withNext1645(199.6, "index.html"),
  },
  // LOWERED 1200 → 1100 on 2026-09-17, and this time something got LIGHTER:
  // jszip left the tool pages' load-time graph (a 129 KB chunk that rode
  // every page via the static import in src/lib/pdf/browser.ts, now fetched
  // at first ZIP-producing run — see loadZipArchive there). Measured with weigh()
  // over both artifacts: 1176 → 1060 KB. The tighter figure is the guard:
  // under the old 1200, a static jszip import could have quietly returned
  // (1060 + 129 = 1189 fits); under 1100 it cannot.
  //
  // RAISED 1100 → 1280 on 2026-10-08, and something DID get heavier: the
  // wave-1 integration branch (322 commits over main 40242277). Both builds
  // weighed with the one shared weigher (scripts/page-weight.ts):
  //
  //     every tool page   1061 KB -> 1241 KB   (+180 KB)
  //     homepage           607 KB ->  675 KB   (+68 KB; budget 700, passes)
  //
  // CORRECTED the same day after an adversarial review rebuilt main and the
  // branch: (1) +40 KB of the homepage's +68 was the WHOLE CATALOGUE riding the
  // root 404's "Did you mean" (b9ccf092 made it lazy: homepage 635 KB, tool
  // pages 1239 KB, guide 625 KB); (2) the catalogue chunk grew 26.1 -> 37.7 KB,
  // about +12 KB, not the +7 below; (3) the items below explain ~139 of the
  // ~178 KB; the other ~40 KB is NOT itemised — the Next 16.3.6 upgrade is a
  // likely share (shared vendor 218 -> 236 KB) but was not measured apart.
  //
  // Matched module by module across the two builds, the growth is:
  //   +57 KB  ToolRunner — the 28 client runners webpack concatenates into
  //           one module; the lane fixes (column order in PDF to Text and
  //           Markdown, refusals that name their cause, telemetry on every
  //           run path, ...).
  //   +25 KB  a new module that carries bookmarks, form fields and links
  //           across page copies (merge keeps forms and bookmarks; dropped
  //           pages no longer ride inside page-tool outputs, L01).
  //   ~+20 KB new client helpers: the selectable-text probe that refuses a
  //           scanned PDF before upload (pdfHasSelectableText), the encryption
  //           verdict sentences, the lost-connection / Keep waiting job
  //           helper, the refusal-to-next-tool links, the options size bound.
  //   ~+12 KB worker panels (HTML render, Request Signatures, PDF structure).
  //   +7 KB   the tool catalogue (per-tool copy and facts).
  //   rest    Next 16.2.9 -> 16.3.6 (29bf276b, published critical/high
  //           advisories) and React with it: shared vendor 218 -> 236 KB.
  // None of it is a library that came back: pdf-lib (411 KB) and jszip
  // (129 KB) are still behind their dynamic boundaries, and either returning
  // statically would overshoot 1280 by far. WHY UP FRONT: per-tool code rides
  // the static ToolRunner dispatch, and splitting that dispatch was measured
  // WORSE (see the top of this file). Re-measuring that trade at today's
  // weight is the open lever; this raise does not claim the weight is good.
  // The margin (+39 KB) is the same as the old 1060 -> 1100 one.
  //
  // LOWERED 1280 -> 814 / 819 / 827 on 2026-10-09 (gz 381.2 -> 260.5 / 260.5
  // / 266.0), and something got LIGHTER: the open lever above, pulled. Every
  // runner and worker panel is now its own chunk, so a tool page loads its
  // own panel and no other tool's (table at the top of this file;
  // own-panel-first-load.test.ts holds WHICH). The three rows no longer weigh
  // the same, so each is measured + margin on its own:
  //
  //     row           before (raw / gz)   after (raw / gz)   ceiling (raw / gz)
  //     rotate-pdf      1239 / 371.1        774 / 250.5        814 / 260.5
  //     ocr-pdf         1239 / 371.1        779 / 250.5        819 / 260.5
  //     summarize-pdf   1239 / 371.1        787 / 256.0        827 / 266.0
  //
  // The margin, itemised — both halves CARRIED OVER, neither widened:
  //   +40 KB raw   the headroom the redesign programme had under 1280
  //                (1,280 - 1,239 = 41), shared by its remaining packages;
  //   +10.0 KB gz  the redesign's tool-page growth allowance (the "+10" in
  //                the gz table above), unchanged.
  // Nothing of the ~465 KB raw / ~120 KB gz this freed is handed out: under
  // 1280 a tool page could have regained 400 KB with nothing failing. A
  // package that needs more raises its row here and names what grew. The
  // other 47 tool pages are bounded by the derived check below.
  //
  // LOWERED again 2026-10-10, to the merged build by the same rule (measured
  // + 40 raw, + 10 gz, both carried over): the merged tool pages are lighter
  // than main's, because WP-06 took WorkerPreview, its NotifyMe and the
  // upload zone off the tool route (table above the rows). Keeping main's
  // figures would hand that out.
  //
  //     row           main 552bed45   merged        ceiling (was)
  //     rotate-pdf      777 / 251.3    765 / 246.6   805 / 256.6  (814 / 260.5)
  //     ocr-pdf         780 / 250.8    773 / 247.4   813 / 257.4  (819 / 260.5)
  //     summarize-pdf   788 / 256.2    782 / 253.1   822 / 263.1  (827 / 266.0)
  //
  // The merge's first build measured 769 / 248.2, 777 / 249.0 and
  // 786 / 254.7 here, and these rows went to 809 / 258.2, 817 / 259.0 and
  // 826 / 264.7; 1.6 gz of that was the layout's duplicated copies (above the
  // rows), fixed, and keeping those figures would hand the 1.6 out.
  //
  // WP-07 (2026-10-10): unchanged — 248.7, 249.6 and 255.2 measured
  // (248.72, 249.57, 255.24), 0.73 of WP-07's 0.8 beyond the layout on
  // each. What the rest of the programme still has to add fits under each
  // (the test after `BUDGETS`: 0.08, 0.03 and 0.06 to spare).
  //
  // WP-08 (2026-10-10): 251.76, 252.25 and 257.86 measured (+3.04, +2.68,
  // +2.62; itemised above the rows), within its 4.5. Each ceiling LOWERED
  // 0.1, to 256.5 / 257.3 / 263.0: the 0.1 WP-08 spent on every page, which
  // the homepage row could not take, comes out of WP-08's own allocation
  // here rather than out of the programme's. What is still to come (WP-11,
  // WP-12, the unallocated 0.4 and the layout's 1.02) fits under each with
  // 1.5 / 1.8 / 1.9 to spare.
  //
  // WP-08 repair (2026-10-11): 252.06, 252.54 and 258.15 (+0.30, +0.29,
  // +0.29; itemised above the rows). Unchanged ceilings; 1.2 / 1.5 / 1.6 to
  // spare.
  //
  // LOWERED 2026-10-29 by each row's saving (the wave, above): 805 / 256.5
  // -> 723 / 229.8, 813 / 257.3 -> 731 / 230.7 (see above: not its saving),
  // 822 / 263.0 -> 740 / 236.3.
  //
  // LOWERED 2026-10-30, the worker run on demand (above BUDGETS): ocr-pdf
  // 731 / 230.7 -> 727 / 228.7, summarize-pdf 740 / 236.3 -> 728 / 231.2;
  // rotate-pdf saved nothing and is unchanged.
  {
    name: "a client-side tool page",
    html: "tools/rotate-pdf.html",
    kb: 723,
    gzKb: withNext1645(229.8, "tools/rotate-pdf.html"),
  },
  {
    name: "a worker tool page",
    html: "tools/ocr-pdf.html",
    kb: 727,
    gzKb: withNext1645(228.7, "tools/ocr-pdf.html"),
  },
  {
    name: "an AI tool page",
    html: "tools/summarize-pdf.html",
    kb: 728,
    gzKb: withNext1645(231.2, "tools/summarize-pdf.html"),
  },
  // A content page. The homepage-class budget is deliberate and does double
  // duty as a leak detector: a guide must never pull the pdf-lib chunk or a
  // runner into a route whose job is prose.
  // TIGHTENED 700 -> 665 on 2026-10-08 (625 KB measured), for the same reason.
  //
  // MERGED 2026-10-10: 628 / 199.6, 1.1 of the +5 gz spent (main +0.7,
  // batch B +0.4). Unchanged. (The merge's first build spent 3.1, 2.0 of it
  // the layout's duplicated copies — fixed, above the rows.)
  //
  // WP-07 raised this 203.5 -> 205.5 (205.3 measured, +5.7, the desk and its
  // sheet the route's first client code); its repair put it back: 201.5
  // measured, +1.9 — the drop layer (+1.4) and the slot that swaps the desk
  // in after the page (+0.5), above the rows. Still the leak detector it
  // was: no runner, no pdf-lib, no catalogue (the desk reads its tool from
  // the server, and the hand-off code arrives with a file). Re-repaired:
  // the same 201.5.
  // LOWERED 665 / 203.5 -> 634 / 193.3 on 2026-10-29 (the wave, above).
  {
    name: "a guide page",
    html: "guides/how-to-merge-pdf-files.html",
    kb: 634,
    gzKb: withNext1645(193.3, "guides/how-to-merge-pdf-files.html"),
  },
  // NEW 2026-10-09. The root 404 ships with EVERY route, which is why the
  // catalogue riding it reached every page (b9ccf092); it had no budget of its
  // own. Measured 635 KB / 202.6 gz, the same chunk set as the homepage.
  //
  // MERGED 2026-10-10: 632 / 200.9, none of the +4 gz spent and 1.7 under
  // the baseline — batch B took 2.4 off it (WP-05: the home route chunk the
  // 404 inherits lost the old upload zone), main added 0.8. Unchanged. (The
  // merge's first build measured 202.9; 2.0 of it the layout's duplicated
  // copies — fixed, above the rows.)
  // LOWERED 675 / 206.6 -> 641 / 195.5 on 2026-10-29 (the wave, above).
  {
    name: "the 404 page",
    html: "_not-found.html",
    kb: 641,
    gzKb: withNext1645(195.5, "_not-found.html"),
  },
  // NEW 2026-10-09. Both are prerendered (they read nothing from the request;
  // pages-static.test.ts holds them to that), so they are weighed here like
  // every other page rather than in a browser. Measured 675 / 214.2 and
  // 732 / 234.0; both legitimately carry the catalogue (see NEEDS_CATALOGUE).
  //
  // RAISED 2026-10-10 by the merge to 222.6 and 239.6, gz only, and
  // LOWERED the same day once the merge stopped duplicating the layout's
  // modules (above the rows): /workspace back to its allowance, /tools to
  // 1.5 over it. Each side used the allowance on its own: batch B left /tools
  // at exactly 219.2 and /workspace at 236.6 of 238.0 (WP-05's commit,
  // before it: "the last two had no headroom left"), and main added its own:
  //
  //   /tools      214.2 -> 220.5 gz, +6.3 of +5: +2.9 by the merge base
  //               (batch A, main to 1634c61a), batch B +2.1 (WP-04/06; the
  //               explorer's "Where it runs" filter and the cards' glyphs
  //               and formats among it), main +0.9 (the split's runtime
  //               map), +0.4 the merge's chunking (the runtime map lists
  //               both sides' async chunks; the route code regrouped).
  //               Ceiling 220.7 = merged + 0.2 gz, which is not allowance:
  //               the page measures 220.475, 0.025 from rounding to 220.4,
  //               and a gate on that edge fails on chunk-id churn between
  //               machines. Any growth a reader could notice is over it. The
  //               merge's first build measured 222.4, 1.9 of it the layout's
  //               duplicated copies.
  //   /workspace  234.0 -> 237.5 gz, +3.5 of +4: +0.7 by the merge base,
  //               batch B +1.9 (WP-04's suggestions read from the files and
  //               the hand-off, less WP-05's 1.4), main +0.6, +0.3 the
  //               merge's chunking. Within its allowance again, so the
  //               ceiling is the allowance, 238.0 (234.0 + 4), not raised:
  //               0.5 gz of the redesign's room is left. The merge's first
  //               build measured 239.4, 1.9 of it the duplicated copies.
  //
  // The raw ceilings did not move (692 and 745 measured).
  //
  // RAISED by WP-07, each to measured + 0.2 gz (above the rows, itemised),
  // and set again by its repair on its own build:
  //   /tools      220.7 -> 222.2 (696 / 222.0): the drop layer and the
  //               runtime's map, +1.5 — exactly the 404's growth. (221.7 on
  //               the first merge, where the route chunk absorbed 3889.)
  //               A drop on /tools opens the ticket dialog, fetched with the
  //               file; nothing of it is in this page's first load.
  //               Re-repaired: the same 222.0 (222.00), so the same 222.2.
  //               The layout's growth still to come cannot fit here, and
  //               could not at WP-07's base either (`LAYOUT_CANNOT_REACH`).
  //   /workspace  238.0 -> 241.4 (753 / 241.2, +3.7): the layer (+1.4), and
  //               the drop panel built on the one drop primitive and
  //               registered as the page's target (+2.3). LOWERED by the
  //               re-repair to 241.0: 750 / 239.6 measured (239.64, +2.2:
  //               the layer and the runtime's map +1.51, the panel +0.66),
  //               and 241.0 is the lowest one-decimal ceiling that takes
  //               the rest of the layout's allowance (1.10) on top with the
  //               0.2 these rows keep for chunk-id churn (239.64 + 1.10 +
  //               0.2 = 240.94) — 241.4 would have handed the 0.4
  //               recovered here to nobody in particular.
  // Both rows were past the redesign's allowance for them before WP-07
  // (/tools 219.2, /workspace 238.0).
  //
  // LOWERED 2026-10-29 (the wave, above): /tools 715 / 222.2 -> 678 / 209.6,
  // /workspace 772 / 241.0 -> 738 / 229.2.
  {
    name: "the tools explorer",
    html: "tools.html",
    kb: 678,
    gzKb: withNext1645(209.6, "tools.html"),
  },
  {
    name: "the workspace",
    html: "workspace.html",
    kb: 738,
    // LOWERED on 2026-12-26 by 0.26 KB. It was raised twice that day, for two
    // new tools (Signature Maker +0.17, Bank Statement to Excel +0.2), because
    // this page lists every tool and carries each one's catalogue row. The
    // same evening 18 search titles left the catalogue: every one had stood
    // behind a page's own since the tools got their copy, so nothing read
    // them. 238,000 -> 237,768 B with both tools in it (gzip -9, first-load
    // chunks, built from an empty .next). What is left of the two raises,
    // 0.11 KB, is the redesign's remainder for the layout (0.14 KB), which
    // this row has to be able to take.
    // RAISED the same day by 0.19 KB, FOR THE OWNER TO CONFIRM, for one new
    // tool, PDF to SVG, by the same rows as the two above: 237,768 ->
    // 237,960 B. The three tools of the day take 0.3 KB together.
    // RAISED on 2026-12-27 by 0.21 KB, FOR THE OWNER TO CONFIRM, for one new
    // tool, SVG to PDF, by the same rows: 237,978 -> 238,185 B, both built on
    // one machine. SVG is also a file the page now recognises.
    gzKb: withNext1645(229.2 + 0.11 + 0.19 + 0.21, "workspace.html"),
  },
  // ADDED 2026-10-23. The status page had no row, and that is how it carried
  // pdf-lib and the tool catalogue unnoticed: 1,193 KB raw / 418.5 KB gz on
  // production, then 707 / 224.1 once alert-vocabulary.ts cut the chain
  // (lazy-chunks.test.ts holds the pdf-lib half). The homepage's margins: a
  // pdf-lib-sized return cannot fit under either ceiling.
  // LOWERED 745 / 232.0 -> 714 / 221.8 on 2026-10-29 (the wave, above).
  // LOWERED 714 / 221.8 -> 709 / 219.7 on 2026-10-30 (the worker run on
  // demand, above): it loaded #223's upload chunk through the security
  // client's availability check.
  {
    name: "the status page",
    html: "status.html",
    kb: 709,
    gzKb: withNext1645(219.7, "status.html"),
  },
] as const;

/**
 * WHAT THE REDESIGN STILL HAS TO ADD, row by row — so a package that spends
 * past its allocation fails here, not in the package after it.
 *
 * The spec's G.1 allocates each row's growth allowance among the packages
 * (tool pages: WP-07 0.8, WP-08 4.5, WP-11 1.5, WP-12 0.3, the layout 2.5;
 * WP-10 offsets itself). A ceiling alone cannot see an overspend: WP-07
 * once spent 2.4 of its 0.8 and every tool row still passed, because the
 * overspend was paid out of WP-08's share — which WP-08 would then have
 * found missing. So each row's headroom (ceiling − measured) is held
 * against the sum of what is still to come there: the packages not yet
 * landed (a package deletes its entry in the PR that lands it), what is
 * left of the layout's allowance, which every page pays (measured from the
 * layout chunk itself against its size at WP-07's base), and the 0.4 G.1
 * allocated to no one — taking it is a re-allocation, so it is held like
 * an allocation still to come. A row that cannot take it all FAILS: there
 * is no record of a shortfall to hide behind (WAS `SHORT_BY`, which held
 * WP-07's tool-row overrun as an "owner decision" and passed — WP-07
 * review, rule 2).
 */
const LAYOUT = {
  /**
   * What is LEFT of G.1's 2.5 KB gz for the root layout's growth, at the
   * base below. WAS 2.5 over 7,071 B (8fd8048a, WP-07's base); on 2026-10-29
   * the layout measured 9,457 B on main 08beadda — 2.33 of the 2.5 spent,
   * 0.17 left — and the wave took Next's web-vitals library out of it
   * (web-vitals-lazy.tsx): 6,754 B. The base moved to what is left, not to
   * a fresh 2.5: re-anchoring with the whole allowance would hand the layout
   * the 2.7 KB the wave freed.
   */
  allowanceKb: 0.17,
  /**
   * The root layout chunk on the wave's builds, 2026-10-29, bytes gz:
   * 6,752-6,754 measured (6,752 after merging #222/#223), set 12-14 B under so chunk-id churn between machines
   * cannot trip the health check below (being under only makes the
   * remainder smaller).
   *
   * Lowered 6,740 -> 6,725 on 2026-10-31 (UTC): the layout chunk gzips to
   * 6,739 B on Windows on main itself (no change of ours; seen on two
   * branches that do not touch the layout), 1 B under the old base, so the
   * health check failed locally on machine churn while CI passed. Diffing
   * a main and a branch layout chunk showed only module-id changes. Lowered,
   * never raised: a smaller base only shrinks the remainder.
   */
  baseBytes: 6_725,
};
/** G.1, tool pages: 10.0 − (0.8 + 4.5 + 1.5 + 0.3 + 2.5), held by no package. */
const UNALLOCATED = 0.4;
/** What the four tools of 2026-10-30 took of {@link UNALLOCATED} (see below). */
const NEW_TOOLS_2026_10_30 = 0.32;
/** What TIFF input for JPG / PNG to PDF took of it on 2026-11-04 (see below). */
const TIFF_INPUT_2026_11_04 = 0.03;
/** What EPUB to PDF, the 56th tool, took of it on 2026-11-06 (see below). */
const EPUB_TO_PDF_2026_11_06 = 0.04;
/** What PDF Viewer, the 59th tool, took of it on 2026-11-10: the last of it (see below). */
const PDF_VIEWER_2026_11_10 = 0.01;
const TOOL_PAGES_TO_COME = {
  // WP-08 landed 2026-10-10 (its 4.5 deleted here, as the rule says).
  //
  // WP-10 and WP-11 landed 2026-10-21 (#195 and #194); their entries are
  // deleted, and what they spent is measured, not allocated (gz, weigher):
  //   WP-10, d0c0316f -> 952734ef:  rotate 251.6 -> 252.1, ocr 250.9 ->
  //     254.6, summarize 256.2 -> 259.6. G.1 gave WP-10 "~0", on the
  //     premise that 14 status fetches and 14 stage lists would dedupe;
  //     since #175 a page loads only its own panel, so there was one of
  //     each per page to begin with, and nothing to offset.
  //   WP-11 + WP-13, merged into WP-10 at 507b6383: rotate 252.1 -> 253.5,
  //     ocr 254.6 -> 255.1, summarize 259.6 -> 260.2 (one merge, one figure).
  // WP-14 (radius vocabulary) was allocated no tool-page growth in G.1.
  //
  // WP-12 landed the same day (#196, 577dda39: the signature and motion
  // layer, which touches the tool page) and kept its 0.3 here for eleven
  // days: the PR that landed it did not delete its entry, as the rule above
  // says it must, and this comment went on calling it "still to come".
  // Deleted 2026-11-01, when the OCR row came up 0.22 short on CI (needs
  // 0.51, has 0.29) while holding back room for work already inside its
  // measured weight. What WP-12 spent is in every measurement since.
  // 0.32 of the unallocated 0.4 TAKEN on 2026-10-30 by the four new
  // in-browser tools (Scan to PDF, Edit PDF Metadata, Resize PDF, Multiple
  // Pages per Sheet) — A RE-ALLOCATION OF G.1, flagged for the owner in that
  // PR. What every tool page pays for four more tools: their registry rows,
  // handoff and file-ceiling rows, directory entries, dispatcher arms and
  // webpack's chunk map. Measured gzip -9 over each page's first load, main
  // e9cdf42c -> the branch: ocr 227.54 -> 227.87, rotate 226.39 -> 226.70,
  // summarize 229.00 -> 229.33, merge 222.22 -> 222.53 (+0.31 each); the
  // weigher's ocr-pdf row then had 0.55 left against 0.86 still to come.
  //
  // 0.03 more TAKEN on 2026-11-04 by TIFF input for JPG / PNG to PDF (#273)
  // — A RE-ALLOCATION OF G.1, flagged for the owner in that PR, as above.
  // CI's ocr-pdf row came up short (needs 0.21, has 0.18). What every page
  // pays, measured gzip -9 over each page's first load on one machine, main
  // 3a5afbd5 -> the branch, both built with an empty webpack cache: ocr
  // 232,846 -> 232,871 B, merge 227,441 -> 227,466 B (+25 B each): two new
  // async chunks in webpack's chunk map (UTIF, the TIFF reader), the format
  // tables, and the page and not-found chunks. It was +46 B with THREE: UTIF's
  // `require("pako")` had moved pako out of pdf-lib's chunk into one shared
  // with UTIF, until `next.config.mjs` pointed that request at a stub
  // (`lazy-chunks.test.ts`, "pako stays inside …"). My first stub's hook
  // never fired, and its byte-identical result was nearly written here as
  // "the stub recovers nothing".
  //
  // 0.04 more TAKEN on 2026-11-06 by EPUB to PDF, the 56th tool — A
  // RE-ALLOCATION OF G.1, flagged for the owner in that PR, as above. What
  // every tool page pays for one more worker tool: its registry and
  // directory rows, the dispatcher arm and webpack's chunk map. Measured
  // gzip -9 over each page's first load on one machine, main 33ad8bd9 (Next
  // 16.4.5) -> the branch, both built from an empty .next: ocr 235,958 ->
  // 235,990 B and summarize 236,867 -> 236,899 B (+32 each), rotate +11.
  // 0.01 of the 0.4 is left.
  //
  // NOT TAKEN from it, but spent on every tool page, 2026-11-09, by batch
  // P6: the thirteen worker batch slugs (`WORKER_BATCHES`, a Set literal in
  // `handoff/capability.ts`, which every tool page's first load carries)
  // cost ~78 B gz each. Measured on the P6 branch's own build from an empty
  // .next: chunk 6864 (preloaded by all 56 tool pages' HTML) gzips -9 to
  // 12,316 B as built and 12,238 B with the literal emptied (perl
  // s/new Set\(\["optimize-web".*?\]\)/new Set([])/), +78 B. It rode the
  // rows' own headroom (every row still passes "what each row has left");
  // it is written here so the next raise of a tool-page budget can
  // attribute those bytes. The same literal is +69 B in 6873 (the
  // workspace's and the ticket's chunk, budgeted in `lazy-chunks.test.ts`)
  // and ~70 B in the lazy chunks 1883 and 906.
  //
  // INVERTED THE SAME DAY (perf/per-tool-first-load): the note above is
  // history. `WORKER_BATCHES`, the runner registry, the kind → mode table
  // and the tool directory left every tool page's first load — the page
  // computes its own row on the server (`toolRunInfoFor`) — and on the
  // worker pages the file-ceiling tables did too (`pickFactsFor`).
  // `lazy-chunks.test.ts` ("no tool page loads a table of every tool")
  // holds all six out of every tool page by their content, and by a
  // shape-blind bound on how many tool slugs one chunk quotes.
  // FREED, main 89486c09 (E:/wtaudit/.next) -> the branch, both built on
  // this machine (Windows) from an empty .next; CI has read up to ~25 B
  // more than this machine on the same tree. TWO figures per page, because
  // the reader receives both: JS is gzip -9 over the page's first-load
  // chunks (what this budget counts); HTML is gzip -9 of the prerendered
  // document, which now carries the page's own row (`toolRunInfoFor`, in
  // React's flight data) and which NO chunk budget sees. NET = JS + HTML.
  //                    JS       HTML   NET
  //   rotate        -1,876     +37   -1,839  (234,851 B first-load JS)
  //   merge         -2,047     +35   -2,012
  //   sign          -2,041     +43   -1,998
  //   pdf-to-jpg    -1,884     +35   -1,849
  //   ocr           -3,492    +205   -3,287  (233,611 B first-load JS)
  //   summarize     -3,471    +323   -3,148
  //   chat-with-pdf -3,106    +529   -2,577
  //   extract-tables -3,480   +826   -2,654  (the largest HTML growth)
  //   extract-images -2,041   +417   -1,624  (the smallest net saving)
  //   all 56 tool pages: JS -142,073, HTML +9,379, net -132,694 (a second
  //   clean build of the same tree read HTML +9,458: each document embeds
  //   the build id, so a page's HTML moves 1-2 B between builds)
  //   home -4/+0, a guide -5/+1, /workspace +1/-1, /tools +44/+0 (the
  //   raster format module moved from its page chunk into the catalogue
  //   chunk it shares).
  // WHERE THE HTML GROWTH COMES FROM. (a) The row itself: ~75 B raw on a
  // client tool, ~440 B on a PDF-taking worker tool (its converters, one
  // entry per converter — the first cut wrote one per FORMAT, 21 rows and
  // +12,703 B gz of HTML over the 56 pages; `RUN_ROW_MAX_BYTES` now bounds
  // the row on the value and on the built document). (b) Most of it, and
  // not a table: React's flight serialiser defers a row once ~3,200 B of it
  // is written (`3200 < serializedSize` -> `deferTask`), so any byte added
  // before that point re-cuts and reorders the rows after it, and gzip's
  // 32 KB window then loses matches between the document's text and its
  // flight copy. Putting main's row back into the branch's document leaves
  // extract-tables +616 and extract-images +375. Under brotli (q11, 4 MB
  // window) the same 56 documents grow +4,264 B, not +9,379, and
  // extract-images +30.
  // SCOPE: these are FIRST-LOAD figures, not bytes transferred per visit.
  // The tables still exist in a shared chunk that the router prefetches
  // after load on every tool page (a review's served-build trace, 56 of 56
  // pages: the request comes from the router's prefetch, and /workspace,
  // linked from the page, holds that chunk in its own first load), so the
  // bytes leave the hydration-critical path;
  // the total a visit transfers is not lower by this much.
  // The freed bytes are NOT handed out here: they are headroom every row
  // keeps, so ocr-pdf, which had 0.00 to spare ("needs 0.16, has 0.16" on
  // this machine), now passes with ~3.4 KB of room.
  // WHAT A TOOL COSTS EVERY TOOL PAGE NOW: no directory row (was ~12-18 B),
  // no registry or mode row (~12 B), no batch slug (~5 B), no file-ceiling
  // row on worker pages (~5-6 B). Measured with two throwaway tools built
  // on this branch, each from an empty .next, gzip -9 over each page's
  // first load against the branch's own build: a worker tool joining an
  // existing panel (a third slug on the repair/optimize route) +1 B on
  // rotate, merge, ocr, summarize and home (webpack's runtime only); a
  // client tool reusing an existing runner kind (a second "rotate" slug)
  // +0 B on all five. Was ~10 B and ~25 B. A tool with a NEW runner kind
  // or panel still pays its dispatcher arm and `next/dynamic` loader in the
  // page chunk and its chunk-map entry (~30-45 B, the analysts' figure; not
  // re-measured here).
  //
  // PDF Booklet Maker, the 57th tool, reuses the 'n-up' runner kind (no
  // dispatcher arm, no loader). Measured on 2026-11-10 over EVERY
  // prerendered page (141), gzip -9 of each page's first-load chunks, main
  // cec860f0 -> the branch at be5c2e00, both built on this machine (Windows)
  // from an empty .next in the same tree:
  //  - 135 pages +10 B: the webpack runtime (3,624 -> 3,634), whose chunk
  //    map gains the lazy optional-content chunk (sheet-embed fetches it
  //    only for a file with layers; page-copy imports it statically);
  //  - tools/overlay-pdf +46 and tools/split-pdf-pages-in-half +49: the
  //    runtime's 10 plus overlay.ts's print/view flag rule (chunks 5328
  //    5,401 -> 5,437 and 4129 5,922 -> 5,961), first-load on those pages;
  //  - /workspace +301 (the NotebookText icon joins the icons chunk, 1047
  //    -> 5578 +104; directory chunk 5320 +147; 7384 +26; page +14) and
  //    /tools +157 (5320 +147): the new tool's catalogue rows, as for every
  //    tool;
  //  - tools/n-up-pdf 245,444 -> 248,546 (+3,102; its runner chunk now
  //    holds booklet-editor.tsx and booklet.ts), and tools/booklet-pdf
  //    loads the same 248,546.
  // Taken from G.1: nothing allocated; the +10 B on every tool page is
  // inside each row's headroom and stated here rather than claimed as zero.
  // WAS "NOTHING TAKEN ... -13 B each", from four sampled pages (ocr,
  // rotate, merge, summarize) none of which loads stamp-controls: the
  // branch then cost 17 tool pages +28 B each through a CheckboxField
  // change, since moved into booklet-editor.tsx (review, 2026-11-10).
  //
  // NOT TAKEN from the unallocated 0.01, 2026-11-10, by Remove
  // Annotations, the 58th tool (a client tool REUSING the metadata runner kind) — flagged
  // for the owner as A RE-ALLOCATION OF G.1 in effect: it rides each row's
  // own headroom, as P6 did above. RE-MEASURED after review round 1 over
  // EVERY prerendered page (scripts/page-weight.ts: gzip per unique chunk,
  // summed), main 69c92fe1 -> the branch, both built from an empty .next on
  // one machine. The first note measured the four G.1 pages and missed
  // thirteen others: the kind labels then sat in offered-kinds.ts (first
  // load of sign, annotate, edit, create-forms, grayscale, split, compress:
  // +156 to +170 B) and Overlay imported the module holding the XFA reader
  // (overlay, n-up: +293 B). Both are fixed and guarded
  // (own-panel-first-load.test.ts, "a shared leaf rides only with the code
  // that uses it"). Now:
  //  - 136 of 141 pages +8 or +9: webpack's runtime +9 (one more async
  //    chunk in its map: the engine, fetched when a file opens), the page
  //    chunk -1. The G.1 four: ocr 233,628 -> 233,636, rotate 234,868 ->
  //    234,876, merge 229,100 -> 229,108, summarize 234,440 -> 234,448.
  //  - /tools +140: the catalogue row (chunk 5320: the tool's name, tagline
  //    and keywords), as any new tool adds.
  //  - workspace +262: that row, the Eraser icon in the icon chunk (+81)
  //    and the intents row (+21).
  //  - flatten-pdf +67: Flatten's engine is in its first load, and the
  //    flags and XFA reader it shares with Remove Annotations' engine are a
  //    module of their own there now, not inlined (+59, and +8).
  //  - edit-pdf-metadata 242,105 -> 245,662 (+3,557): the metadata kind's
  //    runner chunk carries the Remove Annotations panel; remove-annotations
  //    itself 245,662.
  //
  // PDF VIEWER, the 59th tool (merged over Remove Annotations), 2026-11-10: A RE-ALLOCATION OF G.1, FLAGGED
  // FOR THE OWNER. It is the one NEW runner kind ('view') in its batch, so
  // every tool page pays its `next/dynamic` loader and dispatcher arm, and
  // every page on the site its chunk-map entries. Measured gzip -9 over
  // each page's first load, main ad23525e (a detached worktree,
  // E:/wviewer-base, `pnpm install --frozen-lockfile`) -> the branch, both
  // built on this machine (Windows) from an empty .next:
  //                      main      branch    delta
  //   tools/ocr-pdf    233,629 -> 233,718    +89
  //   tools/merge-pdf  229,101 -> 229,190    +89
  //   tools/summarize  234,441 -> 234,530    +89
  //   tools/rotate-pdf 234,869 -> 234,726   -143  (its runner's shared chunks
  //                                                 re-cut: 7880 + 8315 ->
  //                                                 6341 + 8627, -232)
  //   home             202,686 -> 202,737    +51
  //   a guide (/guides) 196,397 -> 196,452   +55
  //   tools/pdf-viewer        -> 227,683  (its own first load: the runner
  //                                         alone; the viewer is a chunk
  //                                         fetched with the first file)
  // Where the +89 is: the page chunk +33 (the loader and the `case "view"`
  // arm, the analysts' ~30-45), webpack's runtime +47 on EVERY page (the
  // chunk map's new entries: the viewer, its pdf.js open, the runner, and
  // the shared editor modules re-cut by the move of page-layout and the
  // zoom steps into `@/lib/pdf/view-layout` and `editor/geometry`; the
  // print module was folded into the viewer's chunk to save one, measured
  // +53 -> +47), the layout +5, chunk 3285 +3 (the "view only" formats
  // line), error/global-error/not-found ±1. Of G.1's 0.4 unallocated, 0.01
  // (10 B) was left: it is TAKEN here, and the other ~79 B on each tool
  // page are PAID FROM EACH ROW'S MEASURED HEADROOM — the tightest being
  // tools/ocr-pdf, which had ~3.4 KB of room after the per-tool first load
  // (above). Nothing is left unallocated after this entry: the next tool
  // with a new runner kind needs the owner to re-open G.1, or to recover
  // bytes first. The pdf-viewer page itself is not a G.1 row.
  //
  // THE WHOLE SITE, not only the rows above (review, 2026-11-10: the table
  // left out the two pages that grew most). Re-measured after the review
  // fixes with a second weigher — gzip -9 over the script chunks each
  // prerendered page's HTML names (it does not count a tool's lazily
  // requested runner chunk, so a tool page reads +80 here against the +89
  // above), main ad23525e -> the branch, every one of 142 pages:
  //   57 tool pages +80, 66 pages +51, 8 +54, 5 +53, one each +47/+48/+56,
  //   home +53, a guide (/guides) +56,
  //   /workspace        234,118 -> 234,435  +317  (+274 before the review
  //                       fixes, measured by the reviewer as its page chunk
  //                       +189, webpack +48 and a chunk re-cut; the fixes
  //                       added +43 — the workspace reads `originPhrase`,
  //                       which gained the "opened" kind)
  //   /tools            212,713 -> 212,906  +193  (+197 before the fixes,
  //                       +176 of it on the page chunk; not attributed
  //                       further)
  // Neither /workspace nor /tools is a G.1 row; both are named here so the
  // owner approving the re-allocation sees every page that pays.
  //
  // NOT TAKEN from the unallocated pool (PDF Viewer took its last 0.01 just
  // above), 2026-11-10, by Edit PDF Bookmarks, the 60th tool (merged over
  // PDF Viewer; a client tool REUSING the metadata runner kind) — flagged
  // for the owner as A RE-ALLOCATION OF G.1 in effect: it rides each row's
  // own headroom, as Remove Annotations did above. Measured with gzip -9 per
  // first-load chunk, main f9c8f1d9 -> the branch, both built from an empty
  // .next on one machine:
  //  - the G.1 four, +31 B each: ocr 233,635 -> 233,666, rotate 234,875 ->
  //    234,906, merge 229,107 -> 229,138, summarize 234,447 -> 234,478.
  //    webpack's runtime +22 (two more async chunks in its map: the
  //    bookmarks editor and engine), the [slug] page chunk +5, not-found
  //    +5, layout -4, error, global-error and main-app +1 each (those
  //    small ones not attributed chunk by chunk).
  //  - edit-pdf-metadata and remove-annotations 245,661 -> 245,861 (+200):
  //    the metadata kind's runner chunk +169 for the bookmarks shell
  //    (bookmarks-host.tsx: the drop box and a lazy loader), and the +31.
  //    edit-pdf-bookmarks itself 245,861.
  //  - WHY LAZY: the same branch with the editor imported statically
  //    (measured, then reverted) put edit-pdf-metadata, remove-annotations
  //    and edit-pdf-bookmarks at 251,127 (+5,266 over lazy). Lazily, the
  //    editor (7,737 B gz) is fetched only on /tools/edit-pdf-bookmarks,
  //    when a file opens, in parallel with the engine and the parse
  //    (`prepare`): one more request on that page, no added round trip in
  //    series, and nothing at run time on the other two pages.
  //
  // RECOVERED, 2026-11-10: each page on a SHARED runner kind loads only its
  // own editor (perf/lazy-variant-panels; `runner/lazy-panel.tsx`, guarded
  // by src/deploy/variant-panels.test.ts). The n-up and metadata kinds'
  // runner chunks held every variant's editor and engine; now each editor
  // is its own chunk, fetched when a file opens (or a press in the drop box
  // says one is coming) beside the parse.
  //
  // RE-MEASURED 2026-11-14, because the figures first written here did not
  // reproduce (review of 6376d6da): they said every page +53 (runtime
  // 3,717 -> 3,770), and its base figures (n-up 248,700, metadata 245,932,
  // ocr 233,648) matched no real install — the review's two trees, each a
  // real `pnpm install`, agreed with each other and not with them, so they
  // came from a build context unlike production's. The draw on every G.1
  // row was understated by about a quarter. Now: gzip -9 over each page's
  // first-load chunks (scripts/page-weight.ts's method), main 7d5f43dc and
  // the branch at cdd208f7 built from an empty .next in ONE tree
  // (E:/wlazyp, its own real install), all 144 prerendered pages. The base
  // agrees with the review's base, built in another tree, within 5 B per
  // page (n-up 248,729 vs 248,724; home 202,774 both).
  //  - tools/n-up-pdf and tools/booklet-pdf 248,729 -> 228,128 (-20,601):
  //    the two editors, n-up.ts, booklet.ts and the overlay placement they
  //    pulled in leave; the kind chunk keeps the two drop boxes, lazyPanel
  //    and its intent hook.
  //  - tools/edit-pdf-metadata, remove-annotations and edit-pdf-bookmarks
  //    245,998 -> 228,224 (-17,774): the metadata editor and engine, the
  //    Remove Annotations panel and its group table, and the stamp-controls
  //    font tables only the metadata editor's fields reached, leave.
  //  - webpack's runtime 3,694 -> 3,754 (+60): its chunk map gains the new
  //    async chunks. 84 pages are +61 (home 202,774 -> 202,835); 37 tool
  //    pages are +74, the runtime and 14 B more in chunks they share —
  //    among them the G.1 four: ocr 233,754 -> 233,828, rotate 234,811 ->
  //    234,885, merge 229,275 -> 229,349, summarize 234,566 -> 234,640.
  //  - 18 other tool pages re-cut by splitChunks once those modules left the
  //    shared groups: 13 smaller (redact -753, fill-forms -717, resize
  //    -534, grayscale -525, watermark -499, flatten -410, overlay -384,
  //    scan -353, annotate/create-forms/edit/sign -263, header-footer -2)
  //    and 5 larger (split-pdf-pages-in-half +116, crop +105, jpg-to-pdf
  //    and png-to-pdf +87, page-numbers +18): chunk boundaries moved.
  //  - WHY EVERY VARIANT, NOT ONLY THE SIBLINGS: leaving the default
  //    editors (Multiple Pages per Sheet's, Edit PDF Metadata's) static
  //    saves two chunk-map entries (~9 B each on every page) and keeps
  //    them, with n-up.ts, the overlay placement, metadata.ts and the font
  //    tables, in Booklet's, Remove Annotations' and Edit PDF Bookmarks'
  //    first loads — the larger half of each saving above, on three pages,
  //    for 18 B on 144.
  // Nothing allocated: the +61/+74 rides each row's headroom (the rows
  // above are fixed figures), as every runtime entry since P6 has, and is
  // stated here rather than netted against the recovered bytes, which are
  // on pages that are not G.1 rows.
  //
  // NOT TAKEN from the (empty) unallocated pool, 2026-11-14, by HTML to
  // PDF's paste box and ZIP input (competitor audit #26) — it rides each
  // row's own headroom, as Edit PDF Bookmarks did above, flagged for the
  // owner as A RE-ALLOCATION OF G.1 in effect. RE-MEASURED against main
  // adb519ab (the first figures here were taken against d28519ad, before
  // main gained the lazy variant panels, and were wrong against it):
  // gzip -9 over each page's first-load chunks (`weighPage`), every one of
  // the 144 prerendered pages (the same set in both builds), main in a
  // detached worktree (E:/whtmlz-base2, its own install) -> the branch at
  // its final review fixes, both built on this machine (Windows) from an
  // empty .next:
  //  - 141 pages +18 to +23 B (18:1, 19:1, 20:64, 21:4, 22:68, 23:2):
  //    webpack's runtime 3,777 -> 3,800 (the async chunks HTML to PDF adds
  //    to its map: its input, the paste box, the ZIP reader with the ZIP
  //    run), the rest +-2 (module ids). The G.1 pages: home 202,838 ->
  //    202,859; ocr 233,886 -> 233,906; rotate 234,961 -> 234,981;
  //    summarize 234,698 -> 234,718; merge 229,407 -> 229,427; /workspace
  //    235,007 -> 235,025.
  //  - /tools 213,273 -> 213,304 (+31): its page chunk 8,085 -> 8,096, the
  //    desk's ZIP answer showing HTML to PDF's card (review round 2).
  //  - tools/html-to-pdf 237,468 -> 240,424 (+2,956): its input moved out of
  //    the shared panel into its own chunk (html-source-area: the drop zone,
  //    the missing-files scan, the paste toggle, the ZIP page picker). Not
  //    a G.1 row.
  //  - tools/webpage-to-pdf and tools/epub-to-pdf 237,468 -> 234,375
  //    (-3,093 each): the panel they share with HTML to PDF no longer
  //    carries HTML to PDF's input or its scan.
  //  - ON DEMAND, not first load: opening the paste box fetches 1,477 B;
  //    picking a ZIP fetches ONE chunk of 4,143 B (the worker's own bounded
  //    directory reader with DecompressionStream, and the ZIP run; 3,473
  //    after review round 1, +670 in round 2 for the per-file bound, the
  //    backslash and code-page-437 name readings). JSZip is not loaded at
  //    all (round 1 replaced it: 36,993 B over three chunks). The desk
  //    ticket's on-demand fetch 34,995 -> 35,070 (+75, chunk 3552: the ZIP
  //    answer now names HTML to PDF) — over that guard's bound, which is
  //    RAISED in lazy-chunks.test.ts with its own note, for the owner.
  //  - WHY the ZIP check stays out of the pick check: a second importer of
  //    `@/lib/uploads/pick-check` split it out of the module every worker
  //    page concatenates it into, +36 B on each (measured on the first cut,
  //    then removed: html-source-area asks the page's own `refuse`).
  //
  // NOT TAKEN from the allocation, 2026-11-14, by Compare PDF's changes by
  // page (audit compare-pdf#4) — flagged for the owner as A RE-ALLOCATION OF
  // G.1 in effect: it rides each row's own headroom, as every runtime entry
  // since P6 has. The comparison (lines, diff, hunks, word marks), its
  // report and its view left the compare runner's chunk for ONE async chunk
  // (`runner/compare/compare-result.tsx`, fetched with the two extractions
  // or as the second file lands; held off every first load by
  // lazy-chunks.test.ts). Measured gzip -9 over each page's first-load
  // chunks (scripts/page-weight.ts's method), main adb519ab (a detached
  // worktree, E:/wcmp1-base, its own `pnpm install --frozen-lockfile`) ->
  // the branch, both built on this machine (Windows) from an empty .next,
  // all 144 prerendered pages:
  //                       main      branch    delta
  //   tools/compare-pdf 230,131 -> 228,787  -1,344  (runner chunk 3090,
  //                                                  7,944 -> 1104, 6,588)
  //   tools/ocr-pdf     233,876 -> 233,888     +12
  //   tools/rotate-pdf  234,951 -> 234,963     +12
  //   tools/merge-pdf   229,397 -> 229,409     +12
  //   tools/summarize   234,688 -> 234,700     +12
  //   tools/pdf-viewer  227,901 -> 227,912     +11
  //   home              202,832 -> 202,842     +10
  //   /tools 213,260 -> 213,271 (+11), /workspace 235,001 -> 235,012 (+11)
  //  - the other 143 pages: +7 (1), +8 (67), +9 (8), +10 (4), +11 (5),
  //    +12 (58); none outside +7..+12. Where it is, on a tool page:
  //    webpack's runtime 3,777 -> 3,788 (+11, the chunk map's one new
  //    entry), the [slug] page chunk +3, main-app and not-found -1 each.
  //  - the ticket's on-demand fetch is byte-identical (34,995 B over the
  //    same eight chunk files, hashes unchanged).
  // Nothing allocated: the +12 on each G.1 row is inside its headroom.
  // RE-MEASURED the same way after the review fixes (running lines, case
  // folding, tokenizer, row budget, view), all inside the async chunk:
  // compare-pdf 230,131 -> 228,788 (-1,343); every other page +8..+13
  // (+8 (1), +9 (67), +10 (8), +11 (4), +12 (5), +13 (58)). The extra 1 B
  // everywhere is webpack's runtime, 3,777 -> 3,789 (+12, was +11): the
  // compare chunk's new content hash gzips a byte worse. Still inside
  // every G.1 row's headroom.
  // RE-MEASURED after the second review's fixes (furniture decided against
  // both files, word pairing, the stepped comparison, the memoised rows),
  // against a fresh main build (E:/wcmp1-base2, adb519ab, its own install;
  // its figures differ from the first base by a few bytes of chunk hashes):
  // compare-pdf 230,139 -> 228,749 (-1,390: the runner's "ignoring ..."
  // note moved into the async chunk); every other page +3..+12 (+3 (1),
  // +4 (58), +5 (1), +6 (66), +7 (10), +8 (2), +9 (4), +12 (1:
  // _global-error)); home 202,834 -> 202,842, /tools 213,264 -> 213,271,
  // /workspace 235,003 -> 235,012, merge/ocr/rotate/summarize +4, pdf-viewer
  // +3. Webpack's runtime 3,776 -> 3,788 (+12). The ticket's on-demand fetch
  // is still 34,995 B. Inside every G.1 row's headroom.
  //
  // NOT TAKEN, 2026-11-15, by the per-page image budget
  // (fix/image-budget-residuals, four review rounds; re-measured after
  // round 4 removed the map's decryption path): gzip -9 over each page's
  // first-load chunks (scripts/page-weight.ts's method), main adb519ab and
  // the branch at ab3ed393, each built from an empty .next in its own real
  // install (E:/wimgb-base, E:/wimgb), all 144 pages.
  //  - webpack's runtime 3,753 -> 3,764 (+11): 204 -> 205 client chunks;
  //    the new one is the pdf.js loader, split out of a lazy chunk once
  //    Request Signatures stopped importing the renderer statically. Most
  //    pages +16/+17 (66 and 44 pages; home 202,835 -> 202,853 +18); the
  //    G.1 four: ocr 233,884 -> 233,901 (+17), rotate 234,959 -> 235,004
  //    (+45), merge 229,405 -> 229,436 (+31), summarize 234,696 -> 234,713
  //    (+17).
  //  - rotate, organize, extract and remove pages +45: the board tile's
  //    name carries the note when a tile is a button (a button's contents
  //    are presentational), about +28 over the runtime's share.
  //  - crop-pdf 244,428 -> 244,536 (+108): Auto-crop's kept-whole notice
  //    and the note as the preview's alt (its words ride the lazy chunk).
  //  - request-signatures 238,128 -> 235,413 (-2,715): the renderer is now
  //    imported with the preview. Imported statically it was +688 here
  //    (review r3): the budget's additions split render.ts out of the
  //    chunk it shared with this page, a re-cut no row's budget caught.
  //  - every other page +13..+31 (workspace +13, redact +15, the eight
  //    category pages +19, pdf-to-jpg/png, grayscale, chat, tools +21,
  //    status +26, merge +31).
  // The ticket's on-demand fetch (lazy-chunks.test.ts) is 34,995 B against
  // its 34.23 KB (35,051 B) bound: 56 B of margin. Nothing allocated: every
  // row above has the headroom (test:bundle green on the branch), as every
  // runtime entry since P6.
  //
  // NOT TAKEN from the allocation, 2026-11-15, by Compare PDF's page view
  // (audit compare-pdf#2, S2: both PDFs side by side, the changes marked on
  // the pages) — flagged for the owner as A RE-ALLOCATION OF G.1 in effect,
  // riding each row's own headroom like every runtime entry since P6.
  // Measured gzip -9 over each page's first-load chunks
  // (scripts/page-weight.ts's method), main f001e412 and the branch, each
  // built in E:/wcmp2 (one real install) from an empty .next, all 144
  // pages:
  //  - every page +26..+35: 138 pages +27 (home 202,894 -> 202,921, /tools
  //    213,340 -> 213,367, merge/ocr/rotate/summarize +27). Webpack's
  //    runtime 3,800 -> 3,836 gz in isolation: the page view's chunk, the
  //    viewer modules it shares with PDF Viewer's chunk, and the viewer's
  //    open re-cut (below) are three more chunk-map entries, not one.
  //  - tools/compare-pdf 228,812 -> 228,834 (+22): the runner's chunk
  //    6,594 -> 6,587 (it hands the run whole to the view; with separate
  //    byte fields it was +51 over the runtime's share).
  //  - tools/pdf-viewer 227,970 -> 228,004 (+34): the runtime, and the
  //    viewer runner's chunk 2,157 -> 2,164 (+7) because its `import()` of
  //    the viewer now names the shared chunk too. NOT byte-identical, as
  //    the brief asked: webpack moved ViewerPage, the text-layer CSS,
  //    viewer-geometry, viewer-search and viewer-copy into a chunk shared
  //    by both views (1632), so opening a file in PDF Viewer fetches
  //    29,184 B over five chunks instead of 27,966 B over four (+1,218 B,
  //    on demand only).
  //  - annotate, edit and sign +35, redact +26: the viewer's open
  //    (`@/lib/pdf/viewer`) gained a second importer (compare-docs), and
  //    its chunk was re-cut (2568 -> 5035 + 7416), +8 on the editor pages.
  //  - on demand: the page view's fetch is 13,505 B (its own 6,056 plus the
  //    shared 1632 and 2111), bounded in lazy-chunks.test.ts; the
  //    comparison's chunk 9,514 -> 10,841 (the view switch, the host, the
  //    refcount).
  // Nothing allocated: every row has the headroom (test:bundle green).
  //
  // RE-MEASURED 2026-11-15 after review r1 (the figures above kept as the
  // record of the reviewed build). The page view's chunks are no longer
  // split (`next.config.mjs`, `compareBorn`) and its documents' open starts
  // at `compare-open.ts`. Main bcb7d39a and the branch, each built from an
  // empty .next in ONE tree (E:/wcmp2-base, its own install: a build's
  // entry module ids hash the tree's absolute path, so two trees differ on
  // every page by a few bytes that are not the change), gzip -9 over each
  // page's first-load chunks, all 144 pages:
  //  - 143 pages +12, the webpack runtime alone (3,833 -> 3,845): two
  //    chunk-map entries, the page view and its open.
  //  - tools/compare-pdf 228,803 -> 228,810 (+7): the runtime, and the
  //    runner's chunk 6,554 -> 6,549.
  //  - tools/pdf-viewer 227,961 -> 227,973 (+12): the runtime only. Its
  //    runner chunk 5381 is 2,152 B as on main and names the same four
  //    chunks, but one id differs (8074 -> 6991): ViewerPage, the text-layer
  //    CSS, viewer-copy and viewer-search have an importer outside PDF
  //    Viewer's chunk, so webpack no longer inlines them into it, and that
  //    chunk's id follows its modules. On demand, opening a file in PDF
  //    Viewer fetches 12,100 B for that chunk against 11,639 (+461, the
  //    branch's own ViewerPage/search edits included) and 2,455 for the open
  //    against 2,427 (+28, its options argument); four chunks, as on main.
  //  - the stylesheet is main's file (3906e9b6), byte for byte.
  //  - on demand from the compare page: the page view 12,460 B in one chunk,
  //    its open 5,034 B (bounded in lazy-chunks.test.ts).
  //
  // NOT TAKEN from the allocation, 2026-11-15, by Compare PDF's Overlay
  // (audit compare-pdf#3, S3: the pages laid over each other, drawn
  // through render.ts's output path) — flagged for the owner, like every
  // runtime entry since P6, as a RE-ALLOCATION OF G.1 in effect. Main
  // 3073867c and the branch, each built from an empty .next in ONE tree
  // (E:/wcmp3, its own install; Node 24, no Node 22 binary on this
  // machine), gzip -9 over each page's first-load chunks, all 144 pages:
  //  - 143 pages +9, the webpack runtime alone (3,845 -> 3,854): one
  //    chunk-map entry, the Overlay's chunk.
  //  - tools/compare-pdf 228,821 -> 228,876 (+55): the runtime, and the
  //    runner's chunk 6,549 -> 6,595 (+46: the no-text verdicts render
  //    `done.mod.CompareVisualRoute`, and the announcement and the Text
  //    tile say the pages can be compared visually). 28,046 B under
  //    EVERY_TOOL_PAGE.
  //  - render.ts's consumers (pdf-to-jpg, pdf-to-png, grayscale-pdf,
  //    redact-pdf, merge-pdf, request-signatures, crop-pdf, workspace and
  //    every page using the page thumbnails): +9 each, the runtime only;
  //    no first-load chunk file of theirs changed. render.ts's own chunk
  //    (414, on demand) 2,720 -> 2,729 (+9, the `maxDevicePx` option); the
  //    Overlay's chunk carries its own copy and declares 414 with it.
  //  - tools/pdf-viewer +9, the runtime only: its runner and open chunks
  //    are main's files.
  //  - the stylesheet is main's file (3906e9b6), byte for byte.
  //  - on demand from the compare page: the Overlay 12,416 B in one chunk
  //    (bounded in lazy-chunks.test.ts); the comparison's chunk 10,827 ->
  //    11,478 (+651: the view switch, the bar line, the Overlay's host and
  //    Compare pages visually). The ticket's fetch reads the same chunk
  //    files as main (the catalogue is unchanged).
  //  RE-MEASURED 2026-11-15 after review r1 (the area test, the scan's live
  //  region and focus, the catalogue line rewritten) and the merge of main
  //  ffe94c44 (#321). Main ffe94c44 and the branch built from an empty
  //  .next in ONE tree (E:/wcmp3-base, its own install), gzip -9 over each
  //  page's first-load chunks, all 144 pages. (Built in two trees, every
  //  page read +3..+6 more: the layout's, the 404's and global-error's
  //  entry module ids hash the absolute path, so they differ by tree.)
  //  - 141 pages +6, the webpack runtime alone (3,846 -> 3,852).
  //  - tools and workspace +13: the runtime, and the catalogue chunk 5320
  //    8,262 -> 8,269 (+7, the compare-pdf line no longer says scans need
  //    OCR first). The ticket's on-demand fetch reads that chunk: +7.
  //  - tools/compare-pdf 228,814 -> 228,891 (+77): the runtime, and the
  //    runner's chunk 1104 6,549 -> 6,620 (+71: the Honest tile, and the
  //    no-text verdicts' Compare pages visually now moves focus).
  //  - the stylesheet is main's file (3906e9b6), byte for byte (read from
  //    E:/wcmp3's build: a build in E:/wcmp3-base scanned a saved .next
  //    copy there and is not a stylesheet figure).
  //  - on demand from the compare page: the Overlay 12,994 B in one chunk
  //    (+578 on the first round: the area test, the scan's live result);
  //    the comparison's chunk 10,827 -> 11,515 (+688).
  //
  // NOT TAKEN from the allocation, 2026-11-15, by Compare PDF's HTML
  // redline (S4: Download redline (HTML), its builder a lazy chunk of its
  // own) — flagged for the owner, like every runtime entry since P6, as a
  // RE-ALLOCATION OF G.1 in effect. The branch rule was decided by bytes:
  // redline-html.ts minified standalone (esbuild) is 4,684 B, 2,266 B gzip
  // -9, at or over 1,000 B, so its own chunk (as S2 and S3), not folded into
  // the comparison's. Main 1c1e5f37 and the branch, each built from an empty
  // .next in ONE tree (E:/wcmp4, its own install), gzip -9 over each page's
  // first-load chunks, all 144 pages:
  //  - 141 pages +11, the webpack runtime alone (3,853 -> 3,864): one
  //    chunk-map entry, the redline's chunk (the plan expected +6 to +9).
  //  - tools +17 and workspace +20: the runtime, and the catalogue chunk
  //    5320 8,269 -> 8,275 (+6, "HTML" in Compare PDF's outputs); workspace
  //    also 7384 2,138 -> 2,141 (+3). The ticket's on-demand fetch reads
  //    both: 35,082 -> 35,091 (+9), its bound RAISED in lazy-chunks.test.ts.
  //  - tools/compare-pdf 228,884 -> 229,059 (+175): the runtime, and the
  //    runner's chunk 1104 6,620 -> 6,784 (+164: the second button, its
  //    prefetch, its retry note, the `ext` argument). 27,862 B under
  //    EVERY_TOOL_PAGE.
  //  - the stylesheet is main's file (3906e9b6), byte for byte: the
  //    redline's CSS lives in the downloaded file, and its words were
  //    chosen so the scanner adds no utility.
  //  - on demand from the compare page: the redline 2,259 B in one chunk
  //    (bounded in lazy-chunks.test.ts); the comparison's chunk 11,515 ->
  //    11,736 (+221: the loader, and report.ts's header fields, changes
  //    sentence, line maps and marks lifted out for both writers).
  //
  // NOT TAKEN from the allocation, 2026-11-15, by Chat with PDF's clickable
  // citations (audit #30, chat-with-pdf#3, slice 1: a [p.N] marker opens
  // the cited page in Delete Pages' zoom dialog, drawn from the bytes the
  // question was sent with) — flagged for the owner, like every runtime
  // entry since P6, as a RE-ALLOCATION OF G.1 in effect. Main 76363bbc and
  // the branch, each built from an empty .next in ONE tree (E:/wchat1-base,
  // its own install), gzip -9 over each page's first-load chunks, all 144
  // pages:
  //  - 84 pages +7 and 58 tool pages +4 (home 202,925 -> 202,932, /tools
  //    213,390 -> 213,397, /workspace 235,113 -> 235,120; ocr, rotate,
  //    merge, summarize, pdf-viewer, remove-pages +4): webpack's runtime
  //    3,864 -> 3,871 in the page's set (213 -> 214 client chunks: the
  //    chat panel's own `next/dynamic` copy of the zoom dialog's chunk), the
  //    [slug] page chunk -3 on tool pages.
  //  - tools/chat-with-pdf 238,531 -> 239,322 (+791): the panel's chunk
  //    5,831 -> 6,618 (+787: chat-answer.tsx, the shared grammar
  //    `@/lib/jobs/chat-citations`, the dialog's loader) and the runtime.
  //    Not a G.1 row. The renderer is NOT in it: the panel starts
  //    `import("@/lib/pdf/render")` on the press rather than importing
  //    use-page-image's seam (that first cut read +1,114, two trees).
  //  - tools/crop-pdf 244,608 -> 244,680 (+72): its runner chunk 6,694 ->
  //    6,762 (+68), use-page-image's `usePageImageState` (the hook now says
  //    "failed" apart from "loading"), first-load there through Crop.
  //  - on demand, on the press: the dialog's chunk 1,739 -> 1,879 (+140,
  //    the failure line and the optional selection chip), and render.ts,
  //    both lazy (lazy-chunks.test.ts green).
  //  - the stylesheet is main's file (3906e9b6), byte for byte.
  // Built in two trees (E:/wchat1 against E:/wchat1-base) every non-chat
  // page read +12 raw / -4..+6 gz instead: entry module ids hash the path.
  // Nothing allocated: every row has the headroom (test:bundle green).
  // The review fixes on the same branch (2026-11-15: an entry's file token,
  // the resume's token check, the citation button's in-flow box), measured
  // the same way in ONE tree (E:/wchat1), 44692525 -> 762c7f9d: the panel's
  // chunk 6,618 -> 6,716 (+98), tools/chat-with-pdf 239,314 -> 239,410 (+96),
  // the other 143 pages -2 (the runtime's map). The stylesheet is still
  // main's file, byte for byte (3906e9b6, 15,323 gz).
  // 2026-11-16, Summarize's chosen pages (audit summarize-pdf#5, slice 5,
  // PR-5a: route admission, heartbeat key, worker read, panel). Main
  // a52f07e6 and the merged branch, each built from an empty .next in ONE
  // tree (E:/wsum5, real installs, same lockfile), gzip -9 over each tool
  // page's first-load chunks; attributed chunk by chunk and then module by
  // module (each chunk parsed, modules matched by webpack id):
  //  - tools/summarize-pdf 235,530 -> 236,720 (+1,190): the panel's chunk
  //    5,049 -> 5,947 (+898) = the panel module 3,673 -> 4,411 (the "Part to
  //    summarize" select, the Pages field, SelectionNotice, with
  //    selection-lazy.ts concatenated in), summarize-pages.ts 319 (its own
  //    module: the lazy judgement imports it too), page-spans-option.ts 155
  //    (kept on first load by the options contract summarize-pdf.ts, which
  //    the panel imports for its defaults; webpack keeps it for the lazy
  //    judgement's exports), less countDeclaredCharacters (157) and
  //    text-lazy (145), which Summarize no longer imports; plus the AI
  //    panels' shared chunk (+261) and the runtime (+31), below.
  //  - chat-with-pdf +303, translate-pdf +302: the AI panels' shared chunk
  //    1,440 -> 1,701 (+261): truncation.ts's chosen-pages notices
  //    (truncation-notice's module 761 -> 805), and page-spans.ts as a
  //    module of its own (361): the Summarize panel now imports it too (one
  //    span formatter), so webpack can no longer concatenate it into
  //    truncation-notice. Plus text.ts's joinPageTexts, an export the lazy
  //    selection now calls (+10 on the six pages loading text.ts: also
  //    compare, pdf-to-text, pdf-to-markdown, split +41), and the runtime.
  //  - ai-extract +239: the shared chunk (+261) and the runtime, less its
  //    panel chunk -53 (text-lazy and countDeclaredCharacters, now imported
  //    only by AI Extract, concatenate into its panel module).
  //  - the other 61 tool and category pages +30..31: the runtime's chunk
  //    map (four new lazy chunks) and, on the 60 [slug] pages, +1 for the
  //    renamed chunk ids in the page chunk.
  //  - on demand, never first load (lazy-chunks.test.ts green): Run's
  //    judgement (summarize-measure, 1,620 raw / 865 gz), the selection
  //    (page-selection, 3,124 / 1,628), the sections (summary-sections,
  //    737 / 535) and the pdf.js outline reader (pdf-outline, 2,757 /
  //    1,337; read only when the key is observed and a file chosen).
  //  AVOIDED, each measured on the merged build and fixed in this PR:
  //  NO_TEXT_IN_CHOSEN_PAGES_MESSAGE in ai-no-text.ts (on every worker
  //  panel's first load through pdf-security-client; the lazy judgement's
  //  use kept it there) cost 20 pages +42..47, moved to summarize-pages.ts;
  //  userSelectionNotice in truncation.ts (a second importer, the Summarize
  //  panel, split truncation out of truncation-notice) cost the four AI
  //  pages +71, moved to ai/selection-notice.ts; extractSelectionOnDemand in
  //  text-lazy.ts rode AI Extract (+110 on its page), moved to
  //  selection-lazy.ts. Before those: summarize +1,269, AI pages +422..470,
  //  16 worker pages +77..82. The first cut also read the outline with
  //  Split's pdf-lib reader: one more first-load chunk and +278 B on ~40
  //  pdf-engine pages (a re-split of every runner's chunks); in ./text,
  //  +272 B on the four pages importing it statically. Both measured, both
  //  abandoned.
  // 2026-11-16, Translate's chosen pages (competitor audit #29, slice 6:
  // route admission, heartbeat key, worker selection, the Pages field). Main
  // 20ce84af and the merged branch, each built from an empty .next in ONE
  // tree (E:/wtr6, same lockfile), gzip -9 over each page's first-load
  // chunks; chunks diffed, then modules matched by webpack id, each module's
  // MARGINAL cost = the chunk's gz less the chunk's gz without it:
  //  - tools/translate-pdf 247,326 -> 248,197 (+871): the panel's chunk
  //    11,272 -> 12,114 (+842) = the panel module and preflight.ts (with
  //    chunking.ts concatenated) 6,245 -> 6,191 + 662 marginal (+608: the
  //    Pages field, the selection notice and translate-pages.ts's sentences,
  //    `sentPages`, and `declareTranslateRun`, the declaration the composed
  //    chain now runs; preflight is a module of its own because the lazy
  //    measure imports `translatePreflight` too — handing it to the measure
  //    as an argument instead was built and measured: -4 here, +3 on 59
  //    pages, abandoned), selection-echo.ts +126 (its own module: Summarize's
  //    panel imports it too), page-spans-option.ts +67 (translate-pdf.ts's
  //    parser), and +41 of compression the separate modules no longer share;
  //    plus the shared worker chunk +23 (below), the runtime +7, the page
  //    chunk -1.
  //    Then review 2026-11-17 (item 1, "You chose" reads the chosen spans
  //    and the window's reach is its own clause; translate-pages.ts now
  //    imports `selectionConfirmed`, already on this page): 248,197 ->
  //    248,280 (+83), so +954 against main. Summarize 236,730 on the same
  //    build (+12, the +13 below within a byte of gzip noise).
  //  - tools/summarize-pdf 236,718 -> 236,731 (+13): its panel chunk 5,947
  //    -> 5,931 (-16) = summarize-pages.ts 163 -> 119 marginal (the
  //    chosen-pages no-text map moved to jobs/chosen-pages-no-text.ts, which
  //    no panel imports; chosen-pages-no-text.test.ts holds that), and
  //    selection-echo.ts as its own module (+140) instead of concatenated
  //    into the panel module (4,045 -> 3,929, -116): Translate's panel is a
  //    second importer, and moving Translate's use into its lazy measure
  //    would leave the module in two chunks, so the split stays (one
  //    definition of the rollback check). Plus the shared chunk +23 and the
  //    runtime +7.
  //  - 19 worker-panel pages (protect, unlock, request-signatures, chat,
  //    ai-extract, the office conversions, status...) +29..33:
  //    translate-limits.ts, which their shared chunks carry, took the
  //    every-page-oversize sentence's "chosen" subject (+23 module gz in the
  //    chunk), plus the runtime.
  //  - the other 123 pages +6..7: the runtime's chunk map (Translate's
  //    measure chunk is new).
  //  - on demand, never first load: Translate's measure (judgement,
  //    page-selection, typed-page-spans, the leaf; 1,598 raw / 843 gz),
  //    fetched only at Run with a non-empty Pages field; Summarize's measure
  //    1,620 / 865 -> 2,150 / 1,062 (typed-page-spans, the leaf). Neither is
  //    one shared async chunk: typed-page-spans and the leaf are inlined into
  //    both measure chunks and page-selection into Translate's (it is also
  //    Summarize's selection chunk), because webpack's async split minimum
  //    keeps modules this small inlined; no page fetches both copies, and a
  //    shared chunk would add a request to each Run.
  //  AVOIDED, measured on the merged build and fixed before review closed:
  //  the no-text map's Translate key in summarize-pages.ts (Summarize's
  //  first load, and Translate's measure made summarize-pages ship in two
  //  chunks) — at 6640369c Summarize was +74, the 19 worker pages +38..44
  //  with the whole oversize clause duplicated, Translate +837 (before
  //  `declareTranslateRun`, +46 of the +871).
  // Nothing allocated: every row has the headroom (test:bundle green).
  // RETURNED, 2026-11-17, by Request Signatures' placement editor (audit
  // #21: drag, resize, the arrow keys, Add a box per signer and type, the
  // box list, a message box, the 8 KB options measure). Measured gzip -9
  // over each page's first-load chunks (scripts/page-weight.ts's method),
  // main 299547d9 and the branch, each built in E:/wreqsig from an empty
  // .next, all 144 pages:
  //  - tools/request-signatures 236,094 -> 234,449 (-1,645): the old
  //    preview statically imported `clampPixelRatio` from render-utils,
  //    which put render-utils and pdf-to-image's raster constants in this
  //    page's first load; the editor draws through usePageImageState, in
  //    its own chunk. The panel's own additions (the message box, the
  //    signer ids, the options measure through the exported
  //    `requestSignaturesJobOptions`, the editor's `import()`) sit inside
  //    that figure.
  //  - every other page -4..-9: the runtime's chunk map (the editor's chunk
  //    is new) and the catalogue's shorter Request Signatures description.
  //  - on demand: the editor's chunk, 14,963 raw / 5,812 gz (the editor,
  //    request-layout.ts, use-page-image), requested WITH the PDF read and
  //    bounded in lazy-chunks.test.ts. The stylesheet lost the two
  //    arbitrary-value classes only the old preview used (its 220 px
  //    width cap and its 8 px label size) and gained none: 15,285 ->
  //    15,273 gz.
  // RECORDED, 2026-11-18, by Create Fillable Forms' Find fields (backlog
  // #17, S2): the button, the suggestions' state and one object handed to
  // the finder's chunk. Measured gzip -9 over each page's first-load chunks
  // (scripts/page-weight.ts's method), main 5370cc73 (E:/wforms2-base) and
  // the branch (= that main + S2, the merged build), each built on Windows:
  //  - tools/create-forms 249,488 -> 249,789 (+301, inside S2's 0.3 KB =
  //    307 B; +302 on an earlier build of the same runner):
  //    the runner chunk +296, webpack's runtime +7 (one more async chunk
  //    in its map), the page/error/main-app chunks -1 net. WAS +759 as first written, with the review list's
  //    handlers, Add and the preview's wiring in the runner; they moved
  //    into the finder's chunk behind one `Finder` object.
  //  - every other page +6..7: the runtime's chunk map.
  //  - on demand, never first load: the finder's chunk, 20,100 B gz,
  //    fetched when Find fields is pressed and bounded in
  //    lazy-chunks.test.ts. No new stylesheet class (inline styles).
  //  RE-MEASURED 2026-11-18 UTC after review round 7's fixes (a loading
  //  line while the chunk arrives; the rest went into the chunk): 249,483
  //  -> 249,788 (+305 <= 307), the runner chunk 7,543 -> 7,839, Fill Forms
  //  +9 (the runtime's map). Now EXECUTABLE: "Create Fillable Forms' first
  //  load" above holds the page against Fill Forms (growth 296 B of 307).
  // Nothing allocated: every row has the headroom (test:bundle green).
  //
  // NOT TAKEN from the (empty) unallocated pool, 2026-11-29, by audit wave
  // 4 lane w2 (fix/audit-w4-w2: page-numbers#1 number styles and front
  // matter, watermark-pdf#3 fields and one copy per name, header-footer#6,
  // overlay-pdf#6 and resize-pdf#6 previews, resize-pdf#4 margins,
  // crop-pdf#2 own margins) — FLAGGED FOR THE OWNER: the wave's house rule
  // was that first-load JS grows on NO page, and these six tool pages
  // grow. It rides each row's own headroom (none of the six is a G.1 row;
  // the G.1 four pay only the runtime's chunk map). Measured gzip -9 over
  // each page's first-load chunks (scripts/page-weight.ts's method), main
  // a9825398 (E:/pdf.xyz-worktrees/wa4b-base, its own install) and the
  // branch merged with that main (E:/pdf.xyz-worktrees/wa4b), each built
  // on Windows from an empty .next, all 144 pages:
  //                        main      branch    delta
  //   tools/resize-pdf   241,874 -> 243,468  +1,594  (runner chunk: the
  //                                                    Margins section,
  //                                                    resizePagePlan and the
  //                                                    margin refusal)
  //   tools/watermark-pdf 244,131 -> 245,550 +1,419  (runner chunk:
  //                                                    the fields, Insert
  //                                                    buttons, the name-list
  //                                                    loaders. WAS +1,534
  //                                                    before review moved the
  //                                                    name list, its bound
  //                                                    and run into the lazy
  //                                                    watermark-recipients)
  //   tools/page-numbers 241,859 -> 243,102  +1,243  (mostly chunk 2136:
  //                                                    numerals.ts, front
  //                                                    matter and their
  //                                                    refusals)
  //   tools/overlay-pdf  243,753 -> 244,672    +919  (each with ~100-160 B
  //   tools/header-footer 242,119 -> 242,905   +786   of the review's
  //                                                    PreviewRoom, which
  //                                                    keeps the lazy
  //                                                    preview's room: the
  //                                                    pick moved About,
  //                                                    CLS up to 0.15)
  //   tools/crop-pdf     245,380 -> 245,884    +504  (own margins, runner)
  //   the G.1 four: ocr 235,568 -> 235,618, rotate 236,063 -> 236,113,
  //     merge 231,529 -> 231,579, summarize 236,908 -> 236,958 (+50 each);
  //     home 203,135 -> 203,189 (+54), /tools +49, /workspace +50.
  //  - the other 131 pages: +46..+85 (+50 on 43, +53 on 70, +54 on 10, the
  //    rest +76..+85 on the tool pages whose runner chunks were re-cut).
  //    Where it is on every page: webpack's runtime 4,072 -> 4,117 (+45,
  //    the chunk map's entries for the five new on-demand chunks, bounded
  //    in lazy-chunks.test.ts, "lane w2's on-demand fetches") and the
  //    layout +8.
  // WHAT THE OWNER IS ASKED: accept this growth on the six tool pages, or
  // have it recovered by loading the new engine code and option sections
  // at call time (the reviewers' third option), which the lane did not do.
  // RULED 2026-12-05 at landing (#422): ACCEPTED. The growth is the new
  // option sections and engine refusals themselves (0.2-0.7% of each page);
  // loading them at call time would add a chunk round trip when a file
  // opens (lazy-chunk waterfalls, 2026-11-08) and more layout shift, for
  // under 1.6 KB gz. The previews already load on demand.
  //
  // NOT TAKEN from the pool either, 2026-12-06, by audit wave 5 lane w5b
  // (fix/audit-w5-w5b: watermark tile spacing and rows, page numbers on
  // chosen pages with a two-page preview, more resize sizes, Auto crop on
  // chosen pages). It rides each row's own headroom; no bound was raised.
  // The lane's figures, gzip -9 over each page's first-load chunks, main
  // 66f427fd -> the lane, each built from an empty .next, all 146 pages
  // (.logs/fl-base.json and fl-lane3.json in its tree):
  //   tools/watermark-pdf +566, tools/page-numbers +499 (each page's own
  //   new controls); 85 other pages +1..+7 (webpack's chunk map, one new
  //   on-demand chunk); 59 pages shrank, down to -362.
  // RULED 2026-12-07 at landing (#427): ACCEPTED, for #422's reason. The
  // bytes are the two pages' own controls; loading them at call time adds
  // a chunk round trip when a file opens, and layout shift, for ~0.5 KB gz
  // a page.
  unallocated:
    UNALLOCATED -
    NEW_TOOLS_2026_10_30 -
    TIFF_INPUT_2026_11_04 -
    EPUB_TO_PDF_2026_11_06 -
    PDF_VIEWER_2026_11_10,
};
/**
 * The table as it stood before WP-08 landed — the positive control below
 * does its arithmetic against THAT, so the control's numbers stay the
 * ones it was written with whatever lands after.
 */
const TOOL_PAGES_TO_COME_AT_WP07 = {
  "WP-08": 4.5,
  "WP-11": 1.5,
  "WP-12": 0.3,
  ...TOOL_PAGES_TO_COME,
  // The whole 0.4, as it stood then — not what is left of it today.
  unallocated: UNALLOCATED,
};
const STILL_TO_COME: Record<string, Record<string, number>> = {
  "tools/rotate-pdf.html": TOOL_PAGES_TO_COME,
  "tools/ocr-pdf.html": TOOL_PAGES_TO_COME,
  "tools/summarize-pdf.html": TOOL_PAGES_TO_COME,
};

/**
 * Rows the layout's remaining growth cannot reach, and why — never because
 * of the package that lists them. Each is held two ways: the layout's
 * remainder must STILL not fit there (an entry that stops being true fails
 * as stale, so it cannot outlive its reason), and nothing else is excused:
 * the row's packages still to come are held as on any row, and its growth
 * is its ceiling's to stop.
 */
const LAYOUT_CANNOT_REACH: Record<string, string> = {
  // "tools.html" was here from WP-07 until 2026-10-20: at its base (8fd8048a)
  // /tools was 220.49 under a 220.7 ceiling the batch-B reconcile set as
  // "measured + 0.2, which is not allowance", with the layout's whole 2.5
  // still to come — 2.3 short. Deleted when the first-load duplicates went
  // (first-load-duplicates.test.ts, next.config.mjs `rootShared`): /tools
  // fell 222.0 -> 216.4 gz with its ceiling unchanged, and the layout's
  // remainder fits there now, so the row is held to it like every other.
};

/** One row's headroom against what is still to come there, KB gz. */
function shortfall({
  html,
  ceiling,
  measured,
  layoutLeft,
  toCome,
}: {
  html: string;
  ceiling: number;
  measured: number;
  layoutLeft: number;
  toCome: Record<string, number>;
}) {
  const needed =
    Object.values(toCome).reduce((sum, kb) => sum + kb, 0) + layoutLeft;
  const left = ceiling - measured;
  return { html, needed, left, short: needed - left };
}

/** The root layout chunk a page loads, gzip -9 bytes. */
function layoutChunkGzBytes(html: string): number {
  const layout = weigh(html)!.sized.filter((c) =>
    /\/chunks\/app\/layout-[0-9a-f]+\.js$/.test(c.url),
  );
  expect(layout, `${html}: exactly one root layout chunk`).toHaveLength(1);
  return layout[0]!.gzBytes;
}

/**
 * Create Fillable Forms' Find fields (S2) may add 0.3 KB gz (307 B) to the
 * page's first load (design.budgets). Until review round 7 that figure was
 * only RECORDED (the comment in TOOL_PAGES_TO_COME), and the page's one
 * executable bound was EVERY_TOOL_PAGE, ~7 KB above it: a comment is not a
 * guard. Held as a RELATIONSHIP, so growth every page shares (the layout,
 * the runtime's map) moves both sides: the page against Fill Forms, its
 * sibling that loads the same kits and not the builder. Measured gzip -9
 * over each page's first load, main 5370cc73 built on Windows from an
 * empty .next (the weigher's per-chunk sum): create-forms 249,483 B,
 * fill-forms 242,447 B, a difference of 7,036 B.
 *
 * RE-ANCHORED 2026-12-28, downwards: Fill Forms names its rows by the printed
 * labels and shows the page beside them (+2.1 KB of its own), and the editor
 * Create Fillable Forms loads lost 0.5 KB, so the old base would have let the
 * builder grow 3.5 KB unseen. Measured the same way on that build:
 * create-forms 251,069 B, fill-forms 247,522 B, a difference of 3,547 B.
 */
const CREATE_FORMS_OVER_FILL_FORMS_BASE_B = 251_069 - 247_522;
const S2_FIRST_LOAD_ALLOWANCE_B = 307;

describe("Create Fillable Forms' first load: Find fields' 0.3 KB", () => {
  it("the page outweighs Fill Forms by no more than it did before Find fields, plus 0.3 KB gz", () => {
    if (!existsSync(APP_DIR)) return;
    const gz = (html: string) => {
      const w = weigh(html);
      expect(w, `${html} is not in the build output`).not.toBeNull();
      return w!.sized.reduce((sum, c) => sum + c.gzBytes, 0);
    };
    const over = gz("tools/create-forms.html") - gz("tools/fill-forms.html");
    // Health: the two pages differ by the builder, as they did at the base.
    expect(over).toBeGreaterThan(CREATE_FORMS_OVER_FILL_FORMS_BASE_B / 2);
    expect(
      over - CREATE_FORMS_OVER_FILL_FORMS_BASE_B,
      `Create Fillable Forms grew ${over - CREATE_FORMS_OVER_FILL_FORMS_BASE_B} B gz over Fill Forms since 2026-12-28`,
    ).toBeLessThanOrEqual(S2_FIRST_LOAD_ALLOWANCE_B);
  });
});

describe("client bundle budget", () => {
  const built = existsSync(APP_DIR);

  it("has a build to measure", () => {
    // Skipping silently when `.next` is absent would make this read green in
    // exactly the situation where it checks nothing.
    expect(
      built,
      "no .next/server/app — run `pnpm build` before this suite (CI does)",
    ).toBe(true);
  });

  it.each(BUDGETS)(
    "$name stays under $kb KB raw and $gzKb KB gz",
    ({ html, kb, gzKb }) => {
      if (!built) return;
      const weight = weigh(html);
      expect(weight, `${html} is not in the build output`).not.toBeNull();
      expect(
        weight!.kb,
        `${html} references ${weight!.chunks} chunks totalling ${weight!.kb} KB against a ${kb} KB budget. Check what was added: a new dependency pulled into a client component reaches every tool page. If the growth is deliberate, raise the budget here and say what grew.`,
      ).toBeLessThanOrEqual(kb);
      expect(
        weight!.gzKb,
        `${html} transfers ${weight!.gzKb} KB gz against a ${gzKb} KB gz ceiling (measured baseline + the redesign's allowance for this page). Print pnpm weigh:pages before and after, and name what grew.`,
      ).toBeLessThanOrEqual(gzKb);
    },
  );

  it("what the redesign still has to add fits what each row has left", () => {
    if (!built) return;
    const layout = layoutChunkGzBytes("index.html");
    // Health: the layout chunk was found and weighed, and has not shrunk
    // below the base it is measured from (a reader that found nothing would
    // credit every row the whole allowance; a layout that got lighter moves
    // the base, as on 2026-10-29).
    expect(layout).toBeGreaterThanOrEqual(LAYOUT.baseBytes);
    const layoutLeft = LAYOUT.allowanceKb - (layout - LAYOUT.baseBytes) / 1024;
    expect(
      layoutLeft,
      "the root layout grew past the redesign's whole allowance for it",
    ).toBeGreaterThanOrEqual(0);
    const rows = BUDGETS.map(({ html, gzKb }) => {
      // Exact, not the weigher's one decimal: rounded, a row 0.04 short
      // read as fitting (249.52 -> 249.5), and one 0.04 over its line read
      // as short — a cliff a chunk hash could cross between machines.
      const w = weigh(html)!;
      const measured = w.sized.reduce((sum, c) => sum + c.gzBytes, 0) / 1024;
      const toCome = STILL_TO_COME[html] ?? {};
      return {
        html,
        // Every package still to come, and the layout's remainder unless
        // it cannot reach this row (`LAYOUT_CANNOT_REACH`).
        fits: shortfall({
          html,
          ceiling: gzKb,
          measured,
          layoutLeft: html in LAYOUT_CANNOT_REACH ? 0 : layoutLeft,
          toCome,
        }),
        // The same, with the layout's remainder: for the stale check.
        withLayout: shortfall({
          html,
          ceiling: gzKb,
          measured,
          layoutLeft,
          toCome,
        }),
      };
    });
    // Health: every budgeted row was weighed, the tool rows with their
    // allocations among them, and every listed row is a budgeted one.
    expect(rows).toHaveLength(BUDGETS.length);
    for (const listed of [
      ...Object.keys(STILL_TO_COME),
      ...Object.keys(LAYOUT_CANNOT_REACH),
    ])
      expect(
        BUDGETS.some((b) => b.html === listed),
        `${listed} is not a budgeted row`,
      ).toBe(true);
    const short = rows
      .filter((r) => r.fits.short > 0)
      .map(
        (r) =>
          `${r.html}: needs ${r.fits.needed.toFixed(2)}, has ${r.fits.left.toFixed(2)}`,
      );
    expect(
      short,
      "rows that cannot take what the redesign still has to add — recover the weight, or bring the owner a re-allocation of G.1 to encode here",
    ).toEqual([]);
    const stale = rows
      .filter((r) => r.html in LAYOUT_CANNOT_REACH && r.withLayout.short <= 0)
      .map((r) => r.html);
    expect(
      stale,
      "LAYOUT_CANNOT_REACH names a row the layout's remainder now fits — delete the entry, so the row is held to it",
    ).toEqual([]);
  });

  it("positive control: the shortfall sum tells a row that fits from one that does not", () => {
    // WP-07 just within its 0.8 beyond the layout (246.6 + 1.4 layout +
    // 0.75): the rest of the programme and the unallocated 0.4 still fit.
    expect(
      shortfall({
        html: "x",
        ceiling: 256.6,
        measured: 248.75,
        layoutLeft: 1.1,
        toCome: TOOL_PAGES_TO_COME_AT_WP07,
      }).short,
    ).toBeLessThanOrEqual(0);
    // …and 0.15 past it, paid from what no package was given: short.
    expect(
      shortfall({
        html: "x",
        ceiling: 256.6,
        measured: 248.95,
        layoutLeft: 1.1,
        toCome: TOOL_PAGES_TO_COME_AT_WP07,
      }).short,
    ).toBeGreaterThan(0);
    // The repair before this one: 250.5 measured, 1.3 of WP-08's share
    // and the whole unallocated 0.4 gone.
    const over = shortfall({
      html: "x",
      ceiling: 256.6,
      measured: 250.5,
      layoutLeft: 1.1,
      toCome: TOOL_PAGES_TO_COME_AT_WP07,
    });
    expect(over.needed).toBeCloseTo(7.8, 5);
    expect(over.left).toBeCloseTo(6.1, 5);
    expect(over.short).toBeCloseTo(1.7, 5);
  });

  it(`every tool page stays under ${EVERY_TOOL_PAGE.kb} KB raw and ${EVERY_TOOL_PAGE.gzKb} KB gz`, () => {
    if (!built) return;
    // DERIVED: every catalogue slug's prerendered page, not a typed sample.
    const pages = tools.map((t) => `tools/${t.slug}.html`);
    const prerendered = new Set(prerenderedPages(NEXT_DIR));
    expect(
      pages.filter((html) => !prerendered.has(html)),
      "catalogue tools with no prerendered page",
    ).toEqual([]);
    // 50 on 2026-10-09; a floor so an emptied catalogue cannot pass.
    expect(pages.length).toBeGreaterThanOrEqual(40);
    const over = pages
      .map((html) => ({ html, w: weigh(html)! }))
      .filter(
        ({ w }) => w.kb > EVERY_TOOL_PAGE.kb || w.gzKb > EVERY_TOOL_PAGE.gzKb,
      )
      .map(({ html, w }) => `${html}: ${w.kb} KB raw / ${w.gzKb} KB gz`);
    expect(
      over,
      "tool pages over the every-tool-page ceiling — a runner or panel grew, or a static import pulled another tool's code in. Name what grew.",
    ).toEqual([]);
  });

  it("keeps the homepage clear of the tool pages' weight", () => {
    if (!built) return;
    const home = weigh("index.html");
    const tool = weigh("tools/rotate-pdf.html");
    if (!home || !tool) return;
    // The homepage does not touch the PDF machinery and must not start. This
    // used to be a ratio (tool ≥ 1.5× home), written when the gap was a leak
    // signal — and the 2026-08-09 pdf-lib deferral broke it from the GOOD
    // direction: tool pages fell toward the homepage, which is the outcome the
    // ratio could not tell from the homepage rising toward tool pages. The
    // honest invariant now is direct: the homepage must reference NO chunk
    // that only tool pages need, expressed as (a) the homepage stays strictly
    // lighter than a tool page, and (b) the homepage's chunk set adds nothing
    // beyond the shared baseline — every homepage chunk also appears on a tool
    // page, so a tool-only chunk can never ride along with the landing page.
    // The absolute ceilings above do the size bounding.
    expect(
      home.kb,
      `the homepage (${home.kb} KB) now outweighs a tool page (${tool.kb} KB) — something tool-specific is imported by a component the landing page renders`,
    ).toBeLessThan(tool.kb);
    // Route chunks (`chunks/app/**`) are each page's own by construction; the
    // machinery a leak would ride in on is the shared/vendor kind.
    const nonRoute = (c: string) => !c.includes("/chunks/app/");
    const toolChunks = new Set(
      chunkList("tools/rotate-pdf.html").filter(nonRoute),
    );
    // ONE exception, found by content, never by name: the home desk's own
    // chunk (WP-05). It is the home page's route code, split out on purpose
    // — the build files `next/link`'s client chunks under the home page's
    // chunk group, so /workspace and the 404 load whatever the home route
    // chunk holds (see hero-desk-island.tsx) — and it carries
    // DESK_ISLAND_MARKER, so nothing else can pass for it.
    const isDeskIsland = (url: string) =>
      readFileSync(
        path.join(NEXT_DIR, url.replace("/_next/", "")),
        "utf8",
      ).includes(DESK_ISLAND_MARKER);
    // …and the chunks the island's own `next/dynamic` load brings with it,
    // read from the build's loadable manifest: the entry whose files include
    // the island's chunk. WP-07 (2026-10-10): the ticket DIALOG reuses the
    // desk's sheet, ticket frame and ticket state, and webpack moved what the
    // two share into one chunk the island now loads beside its own — the
    // same code as before, in two files. Derived, so a chunk the island did
    // not bring is still caught.
    const loadable = JSON.parse(
      readFileSync(path.join(NEXT_DIR, "react-loadable-manifest.json"), "utf8"),
    ) as Record<string, { files: string[] }>;
    const islandLoads = Object.values(loadable).filter((entry) =>
      entry.files.some((f) => isDeskIsland(`/_next/${f}`)),
    );
    expect(islandLoads, "the desk island's loadable entry").toHaveLength(1);
    const withIsland = new Set(islandLoads[0]!.files.map((f) => `/_next/${f}`));
    const extras = chunkList("index.html")
      .filter(nonRoute)
      .filter((c) => !toolChunks.has(c));
    expect(
      extras.filter((c) => !withIsland.has(c)),
      `the homepage references shared chunks no tool page carries — landing-page-only machinery appeared:\n  ${extras.join("\n  ")}`,
    ).toEqual([]);
    // The exception is live, and exactly one chunk carries the island itself:
    // a stale exemption (the desk folded back into the route chunk) fails here.
    expect(extras.filter(isDeskIsland)).toHaveLength(1);
  });

  // A size budget cannot see WHAT rides along, only how much. On 2026-10-08
  // the 404's "Did you mean …?" (MissingPathSuggestion, a client component in
  // the ROOT not-found boundary) imported the catalogue search, and the root
  // not-found ships with every route: the whole catalogue (~32 KB raw) landed
  // in the homepage's and every guide's first load. Both stayed under their
  // 700 KB budgets, so nothing failed. This reads the CONTENT of the first-load
  // chunks instead: no tool's tagline may be in them on a page that does not
  // need it. Markers are derived from the catalogue — every tagline the
  // explorer's own first load carries verbatim (a template-literal tagline
  // such as PDF/A's is stored in pieces, so it cannot be a marker) — and the
  // explorer, which needs the catalogue, is the positive control.
  //
  // TOOL PAGES ARE CHECKED TOO since 2026-10-29. Until then every tool page
  // was exempt and rotate-pdf was the control, because the hand-off notice,
  // the ticket rail and the remedy builder read other tools' names and
  // formats from `@/lib/tools`. They read `@/lib/tools/directory` now (five
  // fields, generated from the catalogue), and the catalogue left every tool
  // page's first load: rotate-pdf 50 -> 0 taglines. The exemption would have
  // let it walk back unseen.
  it("ships the tool catalogue only on pages that need it", () => {
    if (!built) return;
    // Each page's first load is read ONCE, and each chunk file once across
    // all pages (most are shared). Until 2026-10-09 `carrying()` called
    // firstLoad() inside the marker filter — ~50 markers x ~89 pages, every
    // chunk re-read per marker, twice over for the stale check — and the test
    // ran 8.7-17.5 s against vitest's 5 s timeout. Same set, same reads, done
    // once.
    const chunkText = new Map<string, string>();
    const readChunk = (file: string) => {
      let text = chunkText.get(file);
      if (text === undefined) {
        text = readFileSync(file, "utf8");
        chunkText.set(file, text);
      }
      return text;
    };
    const pageText = new Map<string, string>();
    const firstLoad = (html: string) => {
      let text = pageText.get(html);
      if (text === undefined) {
        text = chunkFiles(NEXT_DIR, html).map(readChunk).join("\n");
        pageText.set(html, text);
      }
      return text;
    };
    const control = firstLoad("tools.html");
    const markers = tools
      .map((t) => t.tagline)
      .filter((tagline) => control.includes(tagline));
    // Positive control and health check in one: the explorer carries nearly
    // every tagline. Fewer means the reader went blind (wrong chunk set, a
    // catalogue that moved behind a boundary) and an empty list would pass.
    expect(
      markers.length,
      `positive control: the explorer's first load carries only ${markers.length} of ${tools.length} taglines`,
    ).toBeGreaterThanOrEqual(tools.length - 5);
    // The pages checked are DERIVED: every page the build prerendered. A typed
    // list (it was index.html and one guide) cannot see the next route that
    // starts carrying the catalogue. The pages that legitimately need it at
    // load are named, each with its reason, and an entry that stops carrying it
    // fails, so the list can only shrink toward the truth.
    const NEEDS_CATALOGUE: Record<string, string> = {
      "tools.html": "the /tools explorer filters the catalogue in the client",
      "workspace.html": "the workspace offers every tool for its files",
      // WAS "status.html" ("the status page lists every tool's live state").
      // It lists them from the SERVER render; the catalogue rode to the client
      // only on the alert-posture → observability-barrel chain that also
      // carried pdf-lib, and left with it (2026-10-23, alert-vocabulary.ts).
    };
    const pages = prerenderedPages(NEXT_DIR);
    // Health check, both ways: the walk sees the whole site (89 pages counted
    // on 2026-10-09: 50 tools, 22 guides, 8 categories and 9 others, one of
    // them _global-error), and has not swallowed a second build. The ceiling
    // is a plausibility bound, not a measurement.
    expect(pages.length).toBeGreaterThanOrEqual(60);
    expect(pages.length).toBeLessThanOrEqual(200);
    const carrying = (html: string) => {
      const text = firstLoad(html);
      return markers.filter((m) => text.includes(m)).length;
    };
    const leaks = pages
      .filter((html) => !(html in NEEDS_CATALOGUE))
      .map((html) => ({ html, taglines: carrying(html) }))
      .filter((row) => row.taglines > 0);
    expect(
      leaks,
      `pages that do not need the tool catalogue load it up front — a client component they render imports @/lib/tools (a tool page's runner reads other tools from @/lib/tools/directory)`,
    ).toEqual([]);
    const stale = Object.keys(NEEDS_CATALOGUE).filter(
      (html) => !pages.includes(html) || carrying(html) === 0,
    );
    expect(
      stale,
      "NEEDS_CATALOGUE names a page that no longer carries the catalogue — remove it",
    ).toEqual([]);
  });

  it("the weigher counts every chunk a page names — the flight payload included", () => {
    if (!built) return;
    // The weigher reads `/_next/static/chunks/…js` out of the HTML: the
    // <script> tags and the <link rel="preload">s a `next/dynamic` loader
    // emits. React's flight payload names each client reference's chunks too
    // — JSON-escaped, as `static/chunks/…js`, WITHOUT the `/_next/` — and the
    // browser fetches those as well, so a chunk named ONLY there would load
    // and weigh nothing. Checked over both builds on 2026-10-09 (main, and
    // the split): none was. This holds that over every page, rather than a
    // comment asserting it.
    const anyForm = /static\/chunks\/[^"'\\]+?\.js/g;
    const flightBlock = /self\.__next_f\.push\(\[[\s\S]*?\]\)/g;
    const blind: string[] = [];
    let flightNamed = 0;
    for (const html of prerenderedPages(NEXT_DIR)) {
      const text = readFileSync(path.join(APP_DIR, html), "utf8");
      const counted = new Set(
        chunkList(html).map((u) =>
          decodeURIComponent(u.replace("/_next/", "")),
        ),
      );
      for (const ref of text.match(anyForm) ?? []) {
        if (!counted.has(decodeURIComponent(ref)))
          blind.push(`${html}: ${ref}`);
      }
      for (const block of text.match(flightBlock) ?? [])
        flightNamed += (block.match(anyForm) ?? []).length;
    }
    // Positive control: the flight payload's own spelling IS being read, or
    // the empty list below would mean nothing.
    expect(
      flightNamed,
      "chunk names found inside flight payloads",
    ).toBeGreaterThan(100);
    expect(
      [...new Set(blind)],
      "chunks a page names that the weigher does not count",
    ).toEqual([]);
  });

  it("pnpm weigh:pages prints the weights this budget measures", () => {
    if (!built) return;
    // The table a budget change is argued from. It once kept its own copy of
    // the weigher and never learned the [slug] decode, so on the same build
    // it printed 715 KB for a tool page this suite measured at 1,241 KB. Run
    // the real script (node + the tsx CLI, as the repo's other spawned
    // scripts are) and hold every page it prints to weighPage.
    const out = execFileSync(
      process.execPath,
      [
        path.join(process.cwd(), "node_modules", "tsx", "dist", "cli.mjs"),
        path.join(process.cwd(), "scripts", "weigh-pages.ts"),
        "--json",
      ],
      { encoding: "utf8" },
    );
    const rows = JSON.parse(out) as {
      html: string;
      kb: number;
      gzKb: number;
    }[];
    // A relationship, not a count: every page this suite budgets is a row the
    // table prints, so a budget change is argued from a figure the script
    // showed. (A count, "at least as many rows as budgets", was satisfied by a
    // table that printed seven tool pages and no guide.)
    const printed = rows.map((r) => r.html);
    for (const budget of BUDGETS) {
      expect(printed, `weigh:pages does not print ${budget.html}`).toContain(
        budget.html,
      );
    }
    for (const row of rows) {
      const w = weigh(row.html)!;
      expect(row.kb, row.html).toBe(w.kb);
      expect(row.gzKb, row.html).toBe(w.gzKb);
    }
  });
});
