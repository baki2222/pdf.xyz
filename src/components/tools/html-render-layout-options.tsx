"use client";

/**
 * HTML to PDF and Webpage to PDF's page layout: page size, orientation,
 * margins, screen width, "one long page" and the wait before printing. Every value comes from
 * `@/lib/jobs/html-render-options`, the list the job API and the worker
 * validate against, so the menu cannot offer what the worker refuses.
 */
import {
  CHROMIUM_DEFAULT_PAPER_INCHES,
  HTML_MARGINS,
  HTML_ONE_PAGE_MAX_INCHES,
  HTML_ORIENTATIONS,
  HTML_PAGE_SIZES,
  HTML_VIEWPORTS,
  HTML_WAIT_CHOICES,
  HTML_WAIT_LABEL,
  htmlPaperWidthPx,
  htmlPrintGeometry,
  type HtmlMargin,
  type HtmlOrientation,
  type HtmlPageSize,
  type HtmlRenderOptions,
  type HtmlViewport,
} from "@/lib/jobs/html-render-options";

/**
 * The paper "As the page sets it" falls back to, by its name in the menu:
 * Chromium's own default, Letter. Read from the inches, so the sentences
 * below name the paper the worker really prints on.
 */
const FALLBACK_PAPER = HTML_PAGE_SIZES.find(
  (s) =>
    s.inches?.[0] === CHROMIUM_DEFAULT_PAPER_INCHES[0] &&
    s.inches?.[1] === CHROMIUM_DEFAULT_PAPER_INCHES[1],
)!.label;

const SELECT =
  "border-line bg-wash text-fg focus:border-accent/40 rounded-ctl border px-3 py-1.5 text-sm outline-none";

/**
 * " on Letter" while Page size is "As the page sets it": Paper width then
 * follows the page's own @page size, so the pixel figure (computed for the
 * Letter fallback) is only the Letter one. The option label and the note
 * both carry it (review of e7fc8e57: the label said "739 px" for every page).
 */
function paperWidthQualifier(options: HtmlRenderOptions): string {
  return options.pageSize === "auto" ? ` on ${FALLBACK_PAPER}` : "";
}

const waitLabel = (seconds: number) =>
  seconds === 0 ? "None" : `${seconds} second${seconds === 1 ? "" : "s"}`;

/**
 * What a worker that does not prove `htmlPrintWait` is sent: it would refuse
 * the large margin and quietly ignore the wait, so neither is offered, and a
 * choice made before the worker changed goes back to its default.
 */
export function layoutForWorker(
  options: HtmlRenderOptions,
  waitOffered: boolean,
): HtmlRenderOptions {
  if (waitOffered) return options;
  return {
    ...options,
    waitSeconds: 0,
    margin: options.margin === "large" ? "normal" : options.margin,
  };
}

/** The sentence under the controls: what the chosen layout will do. */
export function htmlLayoutNote(options: HtmlRenderOptions): string | null {
  const notes: string[] = [];
  const g = htmlPrintGeometry(options);
  const screen = HTML_VIEWPORTS.find((v) => v.id === options.viewport);
  // Paper width under a tablet's width: many sites then show their tablet
  // or phone layout (audit webpage-to-pdf#5). The widths are the menu's own.
  const tablet = HTML_VIEWPORTS.find((v) => v.id === "tablet")?.width;
  const desktop = HTML_VIEWPORTS.find((v) => v.id === "desktop")?.label;
  const paperPx = htmlPaperWidthPx(options);
  if (!screen?.width && tablet && desktop && paperPx < tablet)
    notes.push(
      `Paper width lays the page out ${paperPx} px wide${paperWidthQualifier(options)}, narrower than a ${tablet} px tablet screen, so a site without print styles may show its tablet or phone layout. Choose ${desktop} under Screen width for its desktop layout.`,
    );
  if (screen?.width) {
    notes.push(
      g.scaleClamped
        ? `This paper is too ${g.scale < 1 ? "narrow" : "wide"} to fit a ${screen.width}px screen: the page is laid out ${Math.round(g.layoutWidthPx)}px wide instead.`
        : `The page is laid out as on a ${screen.width}px-wide screen, then scaled to fit the paper.`,
    );
  }
  if (options.onePage)
    notes.push(
      `One long page: the PDF is a single page as tall as the content, up to ${HTML_ONE_PAGE_MAX_INCHES} inches; anything longer continues on more pages.`,
    );
  if (!g.preferCSSPageSize && options.pageSize === "auto")
    notes.push(
      `The paper is ${FALLBACK_PAPER}, whatever page size the page asks for.`,
    );
  if (options.margin === "large")
    notes.push(
      `Large margins are ${g.marginInches} inch on every side, unless the page's own CSS sets its margins with an @page rule.`,
    );
  if (options.waitSeconds > 0)
    notes.push(
      `The page is printed ${waitLabel(options.waitSeconds)} after it has loaded.`,
    );
  return notes.length > 0 ? notes.join(" ") : null;
}

export function HtmlRenderLayoutOptions({
  value,
  onChange,
  disabled,
  waitOffered = false,
}: {
  value: HtmlRenderOptions;
  onChange: (next: HtmlRenderOptions) => void;
  disabled?: boolean;
  /** The live worker proves `htmlPrintWait`: the large margin and the wait. */
  waitOffered?: boolean;
}) {
  const set = <K extends keyof HtmlRenderOptions>(
    key: K,
    v: HtmlRenderOptions[K],
  ) => onChange({ ...value, [key]: v });
  const note = htmlLayoutNote(value);
  return (
    <fieldset className="flex flex-col gap-3" disabled={disabled}>
      <legend className="text-fg text-xs font-medium">Page layout</legend>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-muted flex flex-col gap-1 text-xs">
          Page size
          <select
            value={value.pageSize}
            onChange={(e) => set("pageSize", e.target.value as HtmlPageSize)}
            className={SELECT}
          >
            {HTML_PAGE_SIZES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        <label className="text-muted flex flex-col gap-1 text-xs">
          Orientation
          <select
            value={value.orientation}
            onChange={(e) =>
              set("orientation", e.target.value as HtmlOrientation)
            }
            className={SELECT}
          >
            {HTML_ORIENTATIONS.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label className="text-muted flex flex-col gap-1 text-xs">
          Margins
          <select
            value={value.margin}
            onChange={(e) => set("margin", e.target.value as HtmlMargin)}
            className={SELECT}
          >
            {HTML_MARGINS.filter((m) => waitOffered || m.id !== "large").map(
              (m) => (
                <option key={m.id} value={m.id}>
                  {m.label}
                </option>
              ),
            )}
          </select>
        </label>
        <label className="text-muted flex flex-col gap-1 text-xs">
          Screen width
          <select
            value={value.viewport}
            onChange={(e) => set("viewport", e.target.value as HtmlViewport)}
            className={SELECT}
          >
            {HTML_VIEWPORTS.map((v) => (
              <option key={v.id} value={v.id}>
                {v.width
                  ? v.label
                  : `${v.label} (${htmlPaperWidthPx(value)} px${paperWidthQualifier(value)})`}
              </option>
            ))}
          </select>
        </label>
        {waitOffered && (
          <label className="text-muted flex flex-col gap-1 text-xs">
            {HTML_WAIT_LABEL}
            <select
              value={value.waitSeconds}
              onChange={(e) => set("waitSeconds", Number(e.target.value))}
              className={SELECT}
            >
              {HTML_WAIT_CHOICES.map((seconds) => (
                <option key={seconds} value={seconds}>
                  {waitLabel(seconds)}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <label className="text-fg flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={value.onePage}
          onChange={(e) => set("onePage", e.target.checked)}
          className="accent-accent size-4"
        />
        One long page
      </label>
      <p className="text-muted text-xs leading-relaxed" aria-live="polite">
        {note}
      </p>
    </fieldset>
  );
}
