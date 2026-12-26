"use client";

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
} from "react";
import { Info, TriangleAlert } from "lucide-react";
import type { ExportFrame } from "@/lib/pdf/editor/geometry";
import {
  newObjectId,
  type Rect,
  type RetypedParagraph,
  type TextEditObject,
} from "@/lib/pdf/editor/model";
import type { ParagraphSession } from "@/lib/pdf/editor/paragraph-session";
import type { Paragraph } from "@/lib/pdf/editor/paragraphs";
import type { RunStyleReader } from "@/lib/pdf/editor/run-styles";
import { editIsForRun, type TextRun } from "@/lib/pdf/editor/runs";
import { CSS_FONT_STACK, needsUnicodeFace } from "@/lib/pdf/editor/text";
import { cn } from "@/lib/utils";
import type { EditorAction, EditorState } from "./editor-state";
import type { TextKit } from "./measure";
import type { TextEditNote } from "./text-edit-note";

/**
 * Edit text by the paragraph (audit edit-pdf#4): the choice, the outlines, the
 * box, and the finished view.
 *
 * While it is typed, the browser wraps the text in a look-alike font and may
 * break a line elsewhere than the file will. The finished view does not: it is
 * drawn from the lines `paragraph-session.ts` laid out, which are the lines the
 * export writes or refuses.
 */

export type TextUnit = "line" | "paragraph";

export type RetypedText = TextEditObject & { paragraph: RetypedParagraph };

export const isParagraph = (o: { kind: string }): o is RetypedText =>
  o.kind === "textedit" && (o as TextEditObject).paragraph !== undefined;

/** A paragraph that can be retyped, on a displayed page. */
export interface ParagraphOutline {
  key: string;
  page: number;
  rect: Rect;
  p: Paragraph<TextRun>;
}

/** Is the font it is written in known? */
const isSettled = ({ paragraph }: RetypedText) =>
  paragraph.face.kind !== "asking";

/** The words that the export writes, as opposed to those it leaves. */
export const writtenWords = ({ paragraph: { lines, kept } }: RetypedText) =>
  lines
    .slice(kept)
    .map((l) => l.text)
    .join(" ");

export function useParagraphs({
  on,
  state,
  dispatch,
  runs,
  frames,
  near,
  loadStyles,
  onNotice,
}: {
  /** Edit text is chosen, by the paragraph. */
  on: boolean;
  state: EditorState;
  dispatch: Dispatch<EditorAction>;
  /** pdf.js's runs of each displayed page that was read. */
  runs: Readonly<Record<number, TextRun[]>>;
  frames: readonly ExportFrame[] | null;
  near: ReadonlySet<number>;
  loadStyles: () => Promise<RunStyleReader>;
  onNotice: (message: string | null) => void;
}) {
  const [session, setSession] = useState<ParagraphSession | null>(null);
  // A font came: what was laid out without it is laid out again.
  const [facesIn, setFacesIn] = useState(0);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { objects, editing, pages } = state;
  const wanted = on || objects.some(isParagraph);
  useEffect(() => {
    if (!wanted || session) return;
    let alive = true;
    Promise.all([loadStyles(), import("@/lib/pdf/editor/paragraph-session")])
      .then(([styles, { openParagraphs }]) => {
        if (alive)
          setSession(openParagraphs(styles, () => setFacesIn((n) => n + 1)));
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [wanted, session, loadStyles, attempt]);
  /** Paragraph was chosen (again): what did not arrive is asked for again. */
  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((n) => n + 1);
  }, []);

  const found = useMemo(() => {
    const out: Record<number, ParagraphOutline[]> = {};
    if (!on || !session || !frames) return out;
    for (const page of near) {
      const source = pages[page]?.source;
      const frame = frames[page];
      // An inserted page has no text to look through.
      if (source === null) out[page] = [];
      if (source == null || !runs[page] || !frame) continue;
      out[page] = session.find(source, runs[page]).map((p) => ({
        key: `g${p.runs[0]![0]!.key}`,
        page,
        rect: session.outline(p, frame),
        p,
      }));
    }
    return out;
  }, [on, session, frames, near, pages, runs]);

  /** `edit` saying `text`, laid out again where its page now is. */
  const relay = useCallback(
    (edit: RetypedText, text: string): RetypedText => {
      const source = pages[edit.page]?.source;
      const frame = frames?.[edit.page];
      const p =
        session && source != null
          ? session.read(source, edit.paragraph.runs)
          : null;
      if (session && p && source != null && frame)
        return session.lay(source, p, text, {
          id: edit.id,
          page: edit.page,
          frame,
          others: objects.filter(
            (o): o is TextEditObject =>
              o.kind === "textedit" && o.page === edit.page && o.id !== edit.id,
          ),
        }) as RetypedText;
      return {
        ...edit,
        text,
        paragraph: {
          ...edit.paragraph,
          face: { kind: "asking", label: "" },
        },
      };
    },
    [session, pages, frames, objects],
  );

  // What was laid out while a font was on its way is laid out again when it
  // comes, and what is said of the text below follows the other edits: that
  // text may have been deleted, or be back.
  useEffect(() => {
    if (!session) return;
    const edits = objects.filter(isParagraph).flatMap((o) => {
      const now = relay(o, o.text);
      return isSettled(now) &&
        (!isSettled(o) || now.paragraph.warning !== o.paragraph.warning)
        ? [now]
        : [];
    });
    if (edits.length > 0) dispatch({ type: "relaid", edits });
  }, [session, facesIn, objects, relay, dispatch]);
  useEffect(() => {
    if (!session) return;
    if (
      editing?.laid &&
      isParagraph(editing.laid) &&
      !isSettled(editing.laid)
    ) {
      const laid = relay(editing.laid, editing.laid.text);
      if (isSettled(laid))
        dispatch({ type: "editText", text: editing.text, laid });
    }
  }, [session, facesIn, editing, relay, dispatch]);

  const start = useCallback(
    ({ p, page }: ParagraphOutline) => {
      const source = pages[page]?.source;
      const frame = frames?.[page];
      if (!session || source == null || !frame) return;
      // Its lines may have been edited by themselves. Their words go into the
      // paragraph, and it takes their place when it is finished.
      const lineEdits = new Map<TextRun, TextEditObject>();
      for (const run of p.runs.flat())
        for (const o of objects)
          if (o.kind === "textedit" && editIsForRun(o, run))
            lineEdits.set(run, o);
      const text = session.withLineEdits(
        p,
        (run) => lineEdits.get(run)?.text ?? null,
      );
      if (text === null) {
        onNotice(
          "A line of this paragraph was edited by itself and can't be joined to the rest. Undo that edit to retype the whole paragraph.",
        );
        return;
      }
      onNotice(null);
      session.warm(source, p);
      const id = newObjectId();
      const base = session.lay(source, p, text, {
        id,
        page,
        frame,
        others: [],
      });
      dispatch({
        type: "startEdit",
        edit: {
          id,
          isNew: true,
          text: base.text,
          base,
          replaces: [...lineEdits.values()].map((o) => o.id),
        },
      });
    },
    [session, pages, frames, objects, dispatch, onNotice],
  );

  /** What is typed into the box. */
  const type = useCallback(
    (text: string) => {
      const base = editing?.base;
      if (base && isParagraph(base))
        dispatch({ type: "editText", text, laid: relay(base, text) });
    },
    [editing, relay, dispatch],
  );

  return { found, failed, retry, start, type, relay };
}

/* ------------------------------ the choice ------------------------------ */

const UNITS = [
  ["line", "Line"],
  ["paragraph", "Paragraph"],
] as const;

/** What a click in Edit text picks up. */
export function TextUnitChoice({
  unit,
  onUnit,
  count,
  failed = false,
  empty = false,
}: {
  unit: TextUnit;
  onUnit: (unit: TextUnit) => void;
  /** Whole paragraphs on the page in view, or null while they are looked for. */
  count: number | null;
  /** The code that looks for them did not arrive. */
  failed?: boolean;
  /** The page in view was read, and has no text that can be changed. */
  empty?: boolean;
}) {
  const hintId = useId();
  const hint = empty
    ? "This page has no text to retype."
    : unit === "line"
      ? "Tap or click a line to retype it."
      : failed
        ? "Paragraphs could not be loaded. Choose Paragraph again to retry, or edit by line."
        : count === null
          ? "Looking for paragraphs…"
          : count === 0
            ? "No paragraph on this page can be retyped as a whole. You can still retype its lines."
            : "A solid outline is a whole paragraph: its text wraps when you retype it. A dashed outline is one line.";
  return (
    <div
      data-text-unit=""
      className="border-line bg-panel rounded-panel flex flex-wrap items-center gap-2 border px-3.5 py-1 text-xs"
    >
      <div
        role="radiogroup"
        aria-label="Edit text by"
        aria-describedby={hintId}
        className="border-line bg-canvas rounded-ctl inline-flex max-w-full border"
      >
        {UNITS.map(([value, label], at) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={unit === value}
            tabIndex={unit === value ? 0 : -1}
            onClick={() => onUnit(value)}
            onKeyDown={(e) => {
              if (!/^Arrow/.test(e.key)) return;
              e.preventDefault();
              // With an item selected, the editor's arrows would move it.
              e.stopPropagation();
              const to = 1 - at;
              onUnit(UNITS[to]![0]);
              e.currentTarget.parentElement
                ?.querySelectorAll<HTMLElement>('[role="radio"]')
                [to]?.focus();
            }}
            className={cn(
              "rounded-ctl inline-flex h-11 min-w-11 items-center justify-center px-3 text-xs font-medium",
              unit === value
                ? "bg-accent/10 text-accent"
                : "text-muted hover:text-fg",
            )}
          >
            {label}
          </button>
        ))}
      </div>
      <p id={hintId} role="status" className="text-muted min-w-0 flex-1">
        {hint}
      </p>
    </div>
  );
}

/* ------------------------------ on the page ------------------------------ */

const outlineLabel = (text: string) =>
  `Edit paragraph “${text.slice(0, 60).trim()}”`;

export function ParagraphOutlineBox({
  outline,
  scale,
  onStart,
}: {
  outline: ParagraphOutline;
  scale: number;
  onStart: (outline: ParagraphOutline) => void;
}) {
  const [hot, setHot] = useState(false);
  const { key, rect, p } = outline;
  // Clear of the letters, which reach the paragraph's own box.
  const gap = 2 / scale;
  return (
    <rect
      data-paragraph-key={key}
      role="button"
      tabIndex={0}
      aria-label={outlineLabel(p.text)}
      x={rect.x - gap}
      y={rect.y - gap}
      width={rect.width + gap * 2}
      height={rect.height + gap * 2}
      fill="#2563eb"
      fillOpacity={hot ? 0.1 : 0.03}
      stroke="#2563eb"
      strokeOpacity={hot ? 1 : 0.7}
      strokeWidth={(hot ? 2 : 1.25) / scale}
      className="outline-none"
      style={{ cursor: "text" }}
      onPointerEnter={() => setHot(true)}
      onPointerLeave={() => setHot(false)}
      onFocus={() => setHot(true)}
      onBlur={() => setHot(false)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          e.stopPropagation();
          onStart(outline);
        }
      }}
    />
  );
}

/**
 * The lines and the paragraphs of a page in the order it is read in, which is
 * the order Tab goes in. Until 2026-12-26 every line came before the first
 * paragraph: 38 stops of a report with a table.
 */
export function inReadingOrder(
  runs: readonly TextRun[],
  paragraphs: readonly ParagraphOutline[],
): (TextRun | ParagraphOutline)[] {
  const at = (o: TextRun | ParagraphOutline) =>
    "p" in o ? o.p.runs[0]![0]!.index : o.index;
  return [...runs, ...paragraphs].sort((a, b) => at(a) - at(b));
}

/** White, or dark behind pale words, which nobody could read on white. */
function paperFor(color: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16));
  return 0.299 * r! + 0.587 * g! + 0.114 * b! > 200 ? "#475569" : "#ffffff";
}

const turned = ({ angle, baseX, baseY }: TextEditObject) =>
  Math.abs(angle) > 0.01 ? `rotate(${angle} ${baseX} ${baseY})` : undefined;

/** The CSS face for the words of a paragraph, and whether it is a Noto one. */
function faceOf(obj: RetypedText, words: string, kit: TextKit) {
  const unicode = needsUnicodeFace(words);
  return {
    unicode,
    family: unicode
      ? kit.family(
          { ...obj, kind: "text", align: "left", lineHeight: 1 } as never,
          words,
        )
      : CSS_FONT_STACK[obj.font],
    weight: !unicode && obj.bold ? 700 : 400,
    slant: !unicode && obj.italic ? "italic" : "normal",
  };
}

/**
 * The finished view: the page's own lines stay in sight down to the first
 * changed one, those under it are covered, and the new ones drawn line by
 * line, each as wide as the export makes it.
 */
export function ParagraphWords({
  obj,
  kit,
  hideWords,
}: {
  obj: RetypedText;
  kit: TextKit;
  hideWords: boolean;
}) {
  const { gone, lines, kept, face, opacity } = obj.paragraph;
  const { unicode, family, weight, slant } = faceOf(
    obj,
    writtenWords(obj),
    kit,
  );
  const pad = Math.max(0.5, obj.size * 0.06);
  // The last letter may reach past its own width, and past a whole pixel.
  const after = Math.max(2, obj.size * 0.2);
  return (
    <g transform={turned(obj)}>
      {gone.map(({ width, down }) => (
        <rect
          key={down}
          data-cover=""
          x={obj.baseX - pad}
          y={obj.baseY + down - obj.size * 0.92 - pad}
          width={width + pad + after}
          height={obj.size * 1.14 + pad * 2}
          fill={paperFor(obj.color)}
        />
      ))}
      {!hideWords &&
        lines.slice(kept).map(({ text, width, down }) =>
          text.length === 0 ? null : (
            <text
              key={down}
              data-paragraph-line=""
              x={obj.baseX}
              y={obj.baseY + down}
              textLength={width > 0 ? width : undefined}
              // Letters that join would come apart.
              lengthAdjust={unicode ? "spacingAndGlyphs" : "spacing"}
              fontFamily={family}
              fontSize={obj.size}
              fontWeight={weight}
              fontStyle={slant}
              fill={obj.color}
              opacity={face.kind === "asking" ? 0.4 : opacity}
              style={{ whiteSpace: "pre", fontKerning: "none" }}
            >
              {text}
            </text>
          ),
        )}
    </g>
  );
}

/* ------------------------------- the box ------------------------------- */

let canvas: CanvasRenderingContext2D | null = null;

/**
 * What to add between the letters of the look-alike, in points, so that it is
 * as wide as the page's font and wraps where the file will, or nearly.
 */
function spacingToFit(
  { paragraph: { lines }, size }: RetypedText,
  { family, weight, slant }: ReturnType<typeof faceOf>,
): number {
  canvas ??= document.createElement("canvas").getContext("2d");
  if (!canvas) return 0;
  canvas.font = `${slant} ${weight} 100px ${family}`;
  canvas.fontKerning = "none";
  let by = 0;
  let letters = 0;
  for (const { text, width } of lines) {
    by += width - (canvas.measureText(text).width * size) / 100;
    letters += text.length;
  }
  return letters === 0 ? 0 : by / letters;
}

const WARNINGS = {
  "over text": "Runs over the text below. That text does not move.",
  "off the page": "Runs off the page. Apply is refused until it is shorter.",
};

/** What the paragraph is written in, said over the box and in the panel. */
export function paragraphNote(obj: RetypedText): TextEditNote {
  const { face, kept } = obj.paragraph;
  const above =
    kept > 0
      ? " The lines above the first one that changes stay as they are."
      : "";
  if (!obj.text.trim())
    return { kind: "deleted", tag: "The paragraph will be deleted", panel: "" };
  switch (face.kind) {
    case "own":
      return {
        kind: "own",
        tag: `Own font: ${face.label}`,
        panel: `Written in the paragraph's own font (${face.label}).${above}`,
      };
    case "asking":
      return {
        kind: "asking",
        tag: "Looking for a font…",
        panel: "Looking for a font that can write this.",
      };
    case "refused":
      return {
        kind: "refused",
        tag: `Can't be written: ${face.label}`,
        panel: `This paragraph can't be written: ${face.label}. Apply will be refused until you change it.`,
      };
    case "substituted":
      return {
        kind: "substituted",
        tag: `Font substituted: ${face.label}`,
        panel: `Font substituted: ${face.label}. The paragraph's own font (${obj.fontName}) can't write everything you typed.${above}`,
      };
  }
}

function Warning({ warning }: Pick<RetypedParagraph, "warning">) {
  return (
    warning && (
      <span
        data-paragraph-warning={warning}
        className="text-warn flex gap-1.5 text-[11px] leading-snug"
      >
        <TriangleAlert className="mt-0.5 size-3 shrink-0" aria-hidden />
        {WARNINGS[warning]}
      </span>
    )
  );
}

/** From the middle of a line down to its baseline, in ems, per face. */
const MIDDLE_TO_BASE = { helvetica: 0.35, times: 0.34, courier: 0.27 };
/** The note's room above the box, in pixels. Near the page's top it goes under. */
const NOTE_PX = 84;
const NOTE_MIN_PX = 200;
/** Between the note and the edge of the view, of a page wider than the view. */
const NOTE_EDGE_PX = 8;

/**
 * Typing over a whole paragraph: a box as wide as the paragraph is, with its
 * line spacing, on its first baseline.
 */
export function ParagraphBox({
  obj,
  text,
  kit,
  scale,
  pageWidth,
  viewWidth,
  onChange,
  onDone,
}: {
  obj: RetypedText;
  text: string;
  kit: TextKit;
  scale: number;
  /** Of the page on screen, in pixels. */
  pageWidth: number;
  /** Of the view the page scrolls in. */
  viewWidth: number;
  onChange: (text: string) => void;
  onDone: () => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const noteRef = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  /** What had the focus: the outline it was opened from, by keyboard. */
  const opener = useRef<Element | null>(null);
  const noteId = useId();
  const { width, leading, kept, gone, warning, face } = obj.paragraph;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    opener.current = document.activeElement;
    el.focus({ preventScroll: true });
    el.setSelectionRange(el.value.length, el.value.length);
    // What it says about the text is no use out of sight.
    noteRef.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  const look = faceOf(obj, text, kit);
  const spacing = face.kind === "own" ? spacingToFit(obj, look) : 0;
  const base = leading / 2 + MIDDLE_TO_BASE[obj.font] * obj.size;
  const least = (kept + gone.length) * leading * scale;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    const tall = Math.max(least, el.scrollHeight);
    el.style.height = `${tall}px`;
    setHeight(tall);
  }, [text, least, spacing, look.family]);
  // A hair of room: one line's letters are not the average's.
  const wide = (width + obj.size * 0.3) * scale;
  // The note is upright on turned text too, so it goes by the box as it stands.
  const turn = (obj.angle * Math.PI) / 180;
  const corners = [0, wide].flatMap((u) =>
    [-base * scale, height - base * scale].map((v) => ({
      x: obj.baseX * scale + u * Math.cos(turn) - v * Math.sin(turn),
      y: obj.baseY * scale + u * Math.sin(turn) + v * Math.cos(turn),
    })),
  );
  const left = Math.min(...corners.map((c) => c.x));
  const top = Math.min(...corners.map((c) => c.y));
  const bottom = Math.max(...corners.map((c) => c.y));
  const noteWidth = Math.min(
    Math.max(wide, NOTE_MIN_PX),
    pageWidth,
    viewWidth - 2 * NOTE_EDGE_PX,
  );
  const note = paragraphNote(obj);

  /** Finished by a key: the keyboard goes on from the edited paragraph. */
  const finish = () => {
    const page = ref.current?.closest("[data-editor-page]");
    const view = page?.closest<HTMLElement>("[data-editor-viewport]");
    onDone();
    requestAnimationFrame(() => {
      const from = opener.current as SVGElement | null;
      // Typed back to what it was, an edited paragraph is an outline again.
      const target =
        page?.querySelector<SVGElement>(`[data-object-id="${obj.id}"]`) ??
        (from?.isConnected ? from : null) ??
        [
          ...(page?.querySelectorAll<SVGElement>("[data-paragraph-key]") ?? []),
        ].find(
          (el) => el.getAttribute("aria-label") === outlineLabel(obj.original),
        ) ??
        view;
      target?.focus({ preventScroll: true });
    });
  };

  return (
    <>
      <div
        className="absolute"
        style={{
          left: obj.baseX * scale,
          top: (obj.baseY - base) * scale,
          transform:
            Math.abs(obj.angle) > 0.01 ? `rotate(${obj.angle}deg)` : undefined,
          transformOrigin: `0 ${base * scale}px`,
        }}
        data-text-editor=""
        onPointerDown={(e) => e.stopPropagation()}
      >
        <textarea
          ref={ref}
          data-paragraph-editor=""
          aria-label={`Edit paragraph, was “${obj.original.slice(0, 80)}”`}
          aria-describedby={`${noteId} ${noteId}-help`}
          value={text}
          spellCheck
          onChange={(e) => onChange(e.target.value)}
          onBlur={onDone}
          onKeyDown={(e) => {
            if (
              e.key === "Escape" ||
              (e.key === "Enter" && (e.ctrlKey || e.metaKey))
            ) {
              e.preventDefault();
              finish();
            }
          }}
          className="outline-accent block resize-none overflow-hidden border-0 p-0 outline-2 outline-offset-2 outline-dashed"
          style={{
            width: wide,
            fontFamily: look.family,
            fontSize: obj.size * scale,
            lineHeight: `${leading * scale}px`,
            letterSpacing: spacing * scale,
            fontWeight: look.weight,
            fontStyle: look.slant,
            color: obj.color,
            background: paperFor(obj.color),
            fontKerning: "none",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
          }}
        />
      </div>
      {/* As wide as the page, so that the note stays in the view when a page
          wider than it is scrolled sideways. */}
      <div
        className="pointer-events-none absolute inset-x-0 flex"
        style={
          top < NOTE_PX
            ? { top: bottom + 6 }
            : { top: top - 6, transform: "translateY(-100%)" }
        }
      >
        {/* Room and not a margin, which a sticky box may not go into. */}
        <span
          className="shrink-0"
          style={{
            width: Math.max(0, Math.min(left, pageWidth - noteWidth)),
          }}
        />
        <div
          data-paragraph-note=""
          className="border-line bg-panel text-fg rounded-tag sticky flex w-max scroll-my-20 flex-col gap-0.5 border px-2 py-1 text-[11px] leading-snug shadow"
          ref={noteRef}
          style={{
            left: NOTE_EDGE_PX,
            right: NOTE_EDGE_PX,
            maxWidth: noteWidth,
          }}
        >
          <span role="status" className="flex flex-col gap-0.5">
            <span id={noteId} data-font-note={note.kind}>
              {note.tag}
            </span>
            <Warning warning={warning} />
          </span>
          <span id={`${noteId}-help`} className="text-muted">
            Enter starts a new line. To finish, press Esc or outside the box.
          </span>
        </div>
      </div>
    </>
  );
}

/* ------------------------------ the panel ------------------------------ */

/** In the panel, for a selected paragraph. */
export function ParagraphInfo({ obj }: { obj: RetypedText }) {
  const note = paragraphNote(obj);
  return (
    <div className="flex flex-col gap-1.5 text-xs">
      <p className="text-muted">
        {obj.text.trim() ? "Now: " : "Was: "}
        <span className="text-fg">
          “{shorten(obj.text.trim() || obj.original)}”
        </span>
        {!obj.text.trim() && " (deleted)"}
      </p>
      <Warning warning={obj.paragraph.warning} />
      {note.panel && (
        <p
          data-font-note={note.kind}
          className="text-muted flex gap-1.5 text-[11px] leading-snug"
        >
          <Info className="mt-0.5 size-3 shrink-0" aria-hidden />
          {note.panel}
        </p>
      )}
      <p className="text-muted text-[11px] leading-snug">
        The words you changed are removed from the file when you apply.
      </p>
    </div>
  );
}

const shorten = (text: string) =>
  text.length > 160 ? `${text.slice(0, 150).replace(/[\s.,;:]+$/, "")}…` : text;
