"use client";

/**
 * The OCR language picker — OCR PDF's, and since 2026-10-24 also PDF to
 * Word's "Recognise text in scans (OCR)". Moved here from
 * `ocr-worker-panel.tsx` unchanged, so both panels offer the same languages,
 * narrowed by the same worker report, with the same warning about choosing
 * the wrong one.
 *
 * Since 2026-12-23 (audit platform#7) the list is long enough to need finding
 * in: a search field, headings by region, a box that scrolls, and a line that
 * names what is picked, since a picked chip can be scrolled out of sight. A
 * chip never moves when it is pressed.
 */
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { Check, Languages } from "lucide-react";
import {
  DEFAULT_OCR_LANGUAGE,
  MAX_OCR_LANGUAGES,
  OCR_LANGUAGE_CODES,
  describeOcrLanguage,
  type OcrLanguage,
} from "@/lib/jobs/ocr";
import { OCR_LANGUAGE_GROUPS } from "@/lib/jobs/ocr-language-groups";
import type { WorkerStatus } from "@/lib/workers/status";
import { cn } from "@/lib/utils";

/**
 * The browser's pick, asked for once per page (the server has no
 * `navigator`). The table from language tags to packs is its own chunk, and
 * a browser that reads only English never asks for it: English is the default.
 */
let browserPick: OcrLanguage[] | null = null;
let asked = false;
const waiting = new Set<() => void>();
function askBrowser() {
  if (asked) return;
  asked = true;
  let tags: readonly string[] = [];
  try {
    tags = navigator.languages?.length
      ? navigator.languages
      : [navigator.language];
  } catch {}
  if (tags.every((tag) => /^en\b/i.test(tag))) return;
  void import("@/lib/jobs/ocr-browser-languages").then(
    (m) => {
      const langs = m.ocrLanguagesFromBrowser(tags);
      // English alone is the default already; there is nothing to explain.
      if (langs.length === 1 && langs[0] === DEFAULT_OCR_LANGUAGE) return;
      browserPick = langs;
      waiting.forEach((tell) => tell());
    },
    () => {
      asked = false; // the default stands; the next panel asks again
    },
  );
}
function onBrowserPick(tell: () => void) {
  waiting.add(tell);
  askBrowser();
  return () => void waiting.delete(tell);
}

/** The search until the own names have loaded: the English name on the chip. */
const byEnglishName = (code: OcrLanguage, query: string) =>
  describeOcrLanguage(code).toLowerCase().includes(query.trim().toLowerCase());

/**
 * `navigator.languages ∩ OCR_LANGUAGES` (spec D.7) — `null` on the server and
 * until its table has loaded, then the browser's answer, so the HTML
 * and the first client render agree.
 */
function useBrowserLanguages(): OcrLanguage[] | null {
  return useSyncExternalStore(
    onBrowserPick,
    () => browserPick,
    () => null,
  );
}

export interface OcrLanguageChoice {
  /** What would be sent: the picks minus any pack the worker lacks. */
  selected: OcrLanguage[];
  /** The packs the worker reports (the whole catalogue until it reports). */
  installed: ReadonlySet<string>;
  /** The worker's report, which also names packs this tool leaves out. */
  status: WorkerStatus | null | undefined;
  /** The browser's languages while they stand, before the reader picks. */
  fromBrowser: readonly OcrLanguage[] | null;
  toggle: (code: OcrLanguage) => void;
  /** The languages this tool offers — the chips drawn; OCR PDF's all. */
  offered: readonly OcrLanguage[];
}

/**
 * `offered` narrows the catalogue for a tool that cannot use all of it —
 * PDF to Word's OCR option leaves out right-to-left scripts
 * (`PDF_TO_WORD_OCR_LANGUAGE_CODES`). A browser pick outside it is dropped
 * exactly as an uninstalled pack is.
 */
export function useOcrLanguageChoice(
  status: WorkerStatus | null | undefined,
  offered: readonly OcrLanguage[] = OCR_LANGUAGE_CODES,
): OcrLanguageChoice {
  // The reader's own picks, once they make one; until then the browser's.
  const [chosen, setChosen] = useState<OcrLanguage[] | null>(null);
  const fromBrowser = useBrowserLanguages();
  const languages = useMemo(
    () => chosen ?? fromBrowser ?? [DEFAULT_OCR_LANGUAGE],
    [chosen, fromBrowser],
  );

  // The packs the worker reports it actually has. Until 2026-09-27 the menu
  // rendered the static catalogue whatever the status said — the heartbeat's
  // report reached the status payload and stopped there, while the FAQ told
  // search results the page reflects it. With no report to read (status still
  // loading, unreachable, or OCR not available) there is nothing to narrow
  // by, so the catalogue stands.
  const installed = useMemo<ReadonlySet<string>>(
    () =>
      new Set(
        (status?.ocr.available
          ? status.ocr.languages
          : OCR_LANGUAGE_CODES
        ).filter((code) => (offered as readonly string[]).includes(code)),
      ),
    [status, offered],
  );

  // What is really selected: the user's picks minus any pack the worker lacks.
  // Derived rather than stored, so the report arriving AFTER a pick still
  // removes it. If that empties the selection (the default English on a worker
  // without it), fall back to the first installed language — the request must
  // never carry a code the worker will refuse.
  const selected = useMemo<OcrLanguage[]>(() => {
    const kept = languages.filter((code) => installed.has(code));
    if (kept.length > 0) return kept;
    const first = OCR_LANGUAGE_CODES.find((code) => installed.has(code));
    return first ? [first] : languages;
  }, [languages, installed]);

  const toggle = useCallback(
    (code: OcrLanguage) => {
      // No check for an uninstalled code here: `selected` drops it on the next
      // render, so a click on a chip the worker cannot run changes nothing.
      const prev = selected;
      if (prev.includes(code)) {
        if (prev.length === 1) return; // keep at least one language
        setChosen(prev.filter((entry) => entry !== code));
        return;
      }
      if (prev.length >= MAX_OCR_LANGUAGES) return; // respect the cap
      setChosen([...prev, code]);
    },
    [selected],
  );

  return {
    selected,
    installed,
    status,
    fromBrowser: chosen ? null : fromBrowser,
    toggle,
    offered,
  };
}

/** The "Languages" block: heading, warning, search, the chips by region. */
export function OcrLanguagePicker({
  choice,
  busy = false,
}: {
  choice: OcrLanguageChoice;
  /** The run was pressed: its languages stay as they are on screen. */
  busy?: boolean;
}) {
  const { selected, installed, fromBrowser, toggle, offered } = choice;
  const [typed, setTyped] = useState<string | null>(null);
  const query = typed ?? "";
  const [names, setNames] = useState<
    typeof import("@/lib/jobs/ocr-language-names") | null
  >(null);
  const matches = names?.matchesOcrLanguage ?? byEnglishName;
  // Asked for when the search is focused, and without a search when there is
  // something to say: the module also words what the browser chose and what
  // cannot be picked.
  const wanted =
    typed !== null || fromBrowser !== null || installed.size < offered.length;
  useEffect(() => {
    if (wanted && !names)
      void import("@/lib/jobs/ocr-language-names").then(
        setNames,
        () => {}, // the English names still work; the next key asks again
      );
  }, [wanted, names, query]);
  const notes = names?.ocrLanguageNotes(choice, query);
  const groups = OCR_LANGUAGE_GROUPS.map((group) => ({
    label: group.label,
    codes: group.codes.filter(
      (code) => offered.includes(code) && matches(code, query),
    ),
  })).filter((group) => group.codes.length > 0);
  const chip = (code: OcrLanguage) => {
    const active = selected.includes(code);
    const notInstalled = !installed.has(code);
    const atCap = !active && selected.length >= MAX_OCR_LANGUAGES;
    const off = busy || notInstalled || atCap;
    return (
      <button
        key={code}
        type="button"
        // aria-disabled, never native: the cap flips exactly while the
        // user is picking languages, and a natively disabled chip would
        // eject their focus and leave the tab order (the #46 rule).
        // toggle respects the cap; `selected` the report.
        onClick={() => {
          if (!busy) toggle(code);
        }}
        aria-disabled={off || undefined}
        aria-pressed={active}
        title={
          notInstalled
            ? notes?.greyed
            : atCap
              ? `Deselect a language first — at most ${MAX_OCR_LANGUAGES} at once.`
              : undefined
        }
        className={cn(
          // 65 of these are in the page's HTML, so it says no class twice.
          "rounded-tag inline-flex h-11 items-center gap-1.5 border px-3 text-xs font-medium transition",
          off && "aria-disabled:cursor-not-allowed aria-disabled:opacity-40",
          active
            ? "border-accent/40 bg-accent/10 text-accent"
            : "border-line bg-wash text-muted hover:border-line-strong hover:text-fg",
        )}
      >
        {active && <Check className="size-3" aria-hidden />}
        {describeOcrLanguage(code)}
      </button>
    );
  };
  return (
    <div className="flex flex-col gap-2">
      <span className="text-muted inline-flex items-center gap-1.5 text-xs font-medium">
        <Languages className="size-3.5" aria-hidden />
        Languages (up to {MAX_OCR_LANGUAGES})
      </span>
      {/*
          The single most useful sentence on this page. OCR against the wrong
          language does not fail — it returns confident-looking nonsense — so a
          user who leaves the default alone gets a successful job and unusable
          output, with nothing anywhere to tell them why.
        */}
      <p className="text-muted text-xs leading-relaxed">
        Select every language printed on the page — a page that mixes Bengali
        with English technical terms needs both. The wrong language does not
        produce an error, it produces plausible-looking gibberish.
      </p>
      <p className="text-fg text-xs" role="status" data-ocr-selected="">
        Selected: {selected.map(describeOcrLanguage).join(", ")}
      </p>
      <input
        type="search"
        value={query}
        onFocus={() => setTyped(query)}
        onChange={(event) => setTyped(event.target.value)}
        aria-label="Find a language"
        placeholder="Find a language"
        autoComplete="off"
        spellCheck={false}
        className="border-line bg-canvas text-fg placeholder:text-muted rounded-ctl h-11 w-full max-w-sm border px-3 text-sm"
      />
      <div
        className="border-line rounded-ctl flex max-h-72 flex-col gap-3 overflow-y-auto border p-2.5"
        role="group"
        aria-label="OCR languages"
      >
        {groups.length === 0 && (
          <p className="text-muted text-xs leading-relaxed" role="status">
            {notes?.search || `No language here matches “${query.trim()}”.`}
          </p>
        )}
        {notes?.greyed && (
          <p className="text-muted text-xs leading-relaxed">{notes.greyed}</p>
        )}
        {groups.map((group) => (
          <div
            key={group.label}
            role="group"
            aria-label={group.label}
            className="flex flex-col gap-1.5"
          >
            <span aria-hidden className="text-muted text-xs">
              {group.label}
            </span>
            <div className="flex flex-wrap gap-1.5">
              {group.codes.map(chip)}
            </div>
          </div>
        ))}
      </div>
      {notes?.browser && (
        <p className="text-muted text-xs leading-relaxed" data-ocr-reason="">
          {notes.browser}
        </p>
      )}
    </div>
  );
}
