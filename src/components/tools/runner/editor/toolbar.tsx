"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  Brush,
  CalendarDays,
  CaseUpper,
  ChevronDown,
  Circle,
  CircleDot,
  Files,
  FormInput,
  ScanSearch,
  Link2,
  PenLine,
  SquareCheck,
  SquareCheckBig,
  UserRound,
  Eraser,
  Replace,
  Highlighter,
  ImagePlus,
  Maximize2,
  MessageSquare,
  Minus,
  MousePointer2,
  MoveUpRight,
  Pencil,
  Redo2,
  Signature,
  Square,
  TextCursorInput,
  SquareSlash,
  StickyNote,
  Strikethrough,
  Type,
  Underline,
  Undo2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { MAX_ZOOM, MIN_ZOOM, ZOOM_STEPS } from "@/lib/pdf/editor/geometry";
import { MARKUP_KINDS, type EditorKind } from "@/lib/pdf/offered-kinds";
import type { EditorFieldType } from "@/lib/pdf/editor/model";
import { HIGHLIGHTER_LABEL, TEXT_MARKUP_LABEL } from "@/lib/pdf/editor/markup";
import { STICKY_LABEL } from "@/lib/pdf/editor/sticky";
import {
  COMMENT_TOOLS,
  toolAllowed,
  type EditorLock,
  type Tool,
} from "./editor-state";

/**
 * The editor's toolbar: every tool is an icon AND its name — a bar of bare
 * icons read as "developer style" to the owner (2026-10-24) — grouped the
 * way a person thinks about the job: Add (text, a picture, a signature),
 * Shapes, Mark up. On a phone each name sits under its icon and the strip
 * scrolls sideways, with a fade at the edge that has more.
 */

export interface ToolButtonSpec {
  tool: Tool;
  label: string;
  key: string;
  icon: typeof Type;
}

const SPEC: Record<Tool, ToolButtonSpec> = {
  select: { tool: "select", label: "Select", key: "V", icon: MousePointer2 },
  text: { tool: "text", label: "Text", key: "T", icon: Type },
  edittext: {
    tool: "edittext",
    label: "Edit text",
    key: "X",
    icon: TextCursorInput,
  },
  image: { tool: "image", label: "Image", key: "I", icon: ImagePlus },
  signature: { tool: "signature", label: "Sign", key: "S", icon: Signature },
  rect: { tool: "rect", label: "Rectangle", key: "R", icon: Square },
  ellipse: { tool: "ellipse", label: "Ellipse", key: "E", icon: Circle },
  line: { tool: "line", label: "Line", key: "L", icon: Minus },
  arrow: { tool: "arrow", label: "Arrow", key: "A", icon: MoveUpRight },
  whiteout: { tool: "whiteout", label: "Whiteout", key: "W", icon: Eraser },
  redact: { tool: "redact", label: "Redact", key: "B", icon: SquareSlash },
  highlight: {
    tool: "highlight",
    label: TEXT_MARKUP_LABEL.highlight,
    key: "H",
    icon: Highlighter,
  },
  underline: {
    tool: "underline",
    label: TEXT_MARKUP_LABEL.underline,
    key: "U",
    icon: Underline,
  },
  strikeout: {
    tool: "strikeout",
    label: TEXT_MARKUP_LABEL.strikeout,
    key: "",
    icon: Strikethrough,
  },
  ink: { tool: "ink", label: "Draw", key: "D", icon: Pencil },
  marker: { tool: "marker", label: HIGHLIGHTER_LABEL, key: "M", icon: Brush },
  note: { tool: "note", label: "Note", key: "N", icon: StickyNote },
  comment: {
    tool: "comment",
    label: STICKY_LABEL,
    key: "C",
    icon: MessageSquare,
  },
  date: { tool: "date", label: "Date", key: "", icon: CalendarDays },
  initials: { tool: "initials", label: "Initials", key: "", icon: CaseUpper },
  name: { tool: "name", label: "Name", key: "", icon: UserRound },
  check: { tool: "check", label: "Check", key: "", icon: SquareCheckBig },
  link: { tool: "link", label: "Link", key: "K", icon: Link2 },
  "field-text": {
    tool: "field-text",
    label: "Text field",
    key: "",
    icon: FormInput,
  },
  "field-checkbox": {
    tool: "field-checkbox",
    label: "Checkbox",
    key: "",
    icon: SquareCheck,
  },
  "field-dropdown": {
    tool: "field-dropdown",
    label: "Dropdown",
    key: "",
    icon: ChevronDown,
  },
  "field-radio": {
    tool: "field-radio",
    label: "Radio",
    key: "",
    icon: CircleDot,
  },
  "field-signature": {
    tool: "field-signature",
    label: "Signature field",
    key: "",
    icon: PenLine,
  },
};

/**
 * The Mark-up group is the offered-kinds list Annotate PDF's page counts,
 * each kind followed by the tools that place a variant of it: Underline and
 * Strikethrough place a highlight object with another `markup` (2026-11-08,
 * audit annotate-pdf#2); Comment places a sticky note (`sticky.ts`,
 * audit annotate-pdf#4); Highlighter draws ink that multiplies (audit
 * annotate-pdf#5).
 */
const MARKUP_TOOLS: Record<(typeof MARKUP_KINDS)[number], Tool[]> = {
  whiteout: ["whiteout"],
  redact: ["redact"],
  highlight: ["highlight", "underline", "strikeout"],
  ink: ["ink", "marker"],
  note: ["note", "comment"],
} satisfies Partial<Record<EditorKind, Tool[]>>;

export const TOOL_GROUPS: { name: string; tools: Tool[] }[] = [
  { name: "Select", tools: ["select"] },
  {
    name: "Add",
    tools: [
      "text",
      "edittext",
      "image",
      "signature",
      "date",
      "initials",
      "name",
      "check",
    ],
  },
  { name: "Link", tools: ["link"] },
  {
    name: "Forms",
    tools: [
      "field-text",
      "field-checkbox",
      "field-dropdown",
      "field-radio",
      "field-signature",
    ],
  },
  { name: "Shapes", tools: ["rect", "ellipse", "line", "arrow"] },
  { name: "Mark up", tools: MARKUP_KINDS.flatMap((k) => MARKUP_TOOLS[k]) },
];

/** The form-field tools, and the field type each places. */
export const FIELD_TOOL: Partial<Record<Tool, EditorFieldType>> = {
  "field-text": "text",
  "field-checkbox": "checkbox",
  "field-dropdown": "dropdown",
  "field-radio": "radio",
  "field-signature": "signature",
};

/** Every tool's button, in toolbar order. */
export const TOOL_BUTTONS: ToolButtonSpec[] = TOOL_GROUPS.flatMap((g) =>
  g.tools.map((t) => SPEC[t]),
);

export { ZOOM_STEPS };

/**
 * What a restricted PDF whose author allows comments lets you do (the help
 * beside the page). The tools are COMMENT_TOOLS by their button labels: the
 * Mark up group's by name, then the Shapes group as "the shapes". Until
 * 2026-11-08 it was typed — "Highlight, Draw, Note and the shapes" — and
 * missed the four mark-up tools the lock had gained that day.
 */
export function lockedCommentHelp(): string {
  const allowed = (name: string) =>
    (TOOL_GROUPS.find((g) => g.name === name)?.tools ?? []).filter((t) =>
      COMMENT_TOOLS.has(t),
    );
  const named = allowed("Mark up").map((t) => SPEC[t].label);
  const shapes = allowed("Shapes").length > 0 ? ["the shapes"] : [];
  const all = [...named, ...shapes];
  const list =
    all.length > 1
      ? `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}`
      : (all[0] ?? "");
  return `${list} are saved as comments, which this PDF's author allows, and the form fields on the page can be filled in. Then Apply & download: the author's restrictions stay in the downloaded file; the other tools need the owner password.`;
}

/** The button at the end of the Forms group (`find-fields.tsx`). */
export const FIND_FIELDS_LABEL = "Find fields";

/** Why every tool but Select is off on a restricted PDF (its tooltip). */
export const LOCKED_TOOL_REASON =
  "Locked by the PDF's author: enter the owner password to use this tool";

function ToolButton({
  label,
  shortcut,
  pressed,
  disabled,
  onClick,
  icon: Icon,
  showLabel = true,
  reason,
  marker,
}: {
  label: string;
  /** Names the button for the code that gives it the focus back. */
  marker?: { "data-find-fields-button": string };
  shortcut?: string;
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
  icon: typeof Type;
  showLabel?: boolean;
  /** Shown as the tooltip of a disabled button: why it is off. */
  reason?: string;
}) {
  return (
    <button
      type="button"
      {...marker}
      aria-label={showLabel ? undefined : label}
      aria-pressed={pressed}
      aria-keyshortcuts={shortcut}
      title={
        disabled && reason
          ? `${label}: ${reason}`
          : shortcut
            ? `${label} (${shortcut})`
            : label
      }
      aria-disabled={disabled || undefined}
      onClick={() => {
        if (!disabled) onClick();
      }}
      className={cn(
        "rounded-ctl inline-flex shrink-0 items-center transition aria-disabled:cursor-not-allowed aria-disabled:opacity-40",
        // Phone: icon over a tiny name. Wider: icon beside the name. A long
        // name gets the width it needs: "Signature field" ran into the next.
        label.length > 12 ? "w-fit" : "w-14",
        "h-11 flex-col justify-center gap-0.5 px-1.5 py-1 text-[10px] leading-none",
        "sm:h-9 sm:w-auto sm:flex-row sm:gap-1.5 sm:px-2.5 sm:text-xs sm:font-medium",
        pressed
          ? "bg-accent/15 text-accent ring-accent/40 ring-1"
          : "text-muted hover:bg-wash hover:text-fg",
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      {showLabel && <span className="whitespace-nowrap">{label}</span>}
    </button>
  );
}

function Divider() {
  return (
    <span aria-hidden className="bg-line mx-1 h-8 w-px shrink-0 self-center" />
  );
}

/** A group of tools with its name: a caption on wide screens, a label for all. */
function Group({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div
      role="group"
      aria-label={name}
      className="flex min-w-0 shrink-0 flex-col gap-0.5 sm:shrink"
    >
      <span
        aria-hidden
        className="text-faint hidden px-1 text-[10px] font-semibold tracking-wide uppercase sm:block"
      >
        {name}
      </span>
      {/* From `sm` a group wraps its own tools inside the toolbar's width.
          Since wave 3 (2026-11-08) the Markup group holds nine tools, 852px
          of buttons, and at 768px a group that could not wrap ran past the
          Strip's clip: Note and Comment were cut off and could not be
          pressed (PR #288's CI, continue-chain at 768 x 1024). On a phone
          the Strip scrolls sideways and nothing is constrained, so nothing
          wraps. */}
      <div className="flex items-center gap-0.5 sm:flex-wrap">{children}</div>
    </div>
  );
}

/** A sideways-scrolling strip that shows a fade on each side with more. */
function Strip({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () =>
      setMore({
        left: el.scrollLeft > 2,
        right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2,
      });
    read();
    el.addEventListener("scroll", read, { passive: true });
    const ro =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    ro?.observe(el);
    return () => {
      el.removeEventListener("scroll", read);
      ro?.disconnect();
    };
  }, []);
  return (
    <div className="relative min-w-0 overflow-x-clip">
      <div
        ref={ref}
        role="toolbar"
        aria-label="Editor tools"
        className="flex min-w-0 [scrollbar-width:none] items-end gap-0.5 overflow-x-auto px-1 py-1 sm:flex-wrap sm:overflow-visible [&::-webkit-scrollbar]:hidden"
      >
        {children}
      </div>
      <span
        aria-hidden
        data-scroll-more="left"
        className={cn(
          "pointer-events-none absolute inset-y-0 left-0 w-6 bg-[linear-gradient(to_right_in_oklab,var(--sf-panel)_0px,transparent_100%)] transition-opacity sm:hidden",
          more.left ? "opacity-100" : "opacity-0",
        )}
      />
      <span
        aria-hidden
        data-scroll-more="right"
        className={cn(
          "pointer-events-none absolute inset-y-0 right-0 w-8 bg-[linear-gradient(to_left_in_oklab,var(--sf-panel)_0px,transparent_100%)] transition-opacity sm:hidden",
          more.right ? "opacity-100" : "opacity-0",
        )}
      />
    </div>
  );
}

export function EditorToolbar({
  tool,
  onTool,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  zoom,
  fit,
  onZoom,
  onFit,
  finding,
  onFind,
  seeking,
  onFindFields,
  onPages,
  pagesOpen = false,
  lock = null,
}: {
  /**
   * A restricted PDF without its owner password: Select, and the comment
   * tools when its author allows comments (`toolAllowed`).
   */
  lock?: EditorLock | null;
  finding: boolean;
  onFind: () => void;
  /** Find fields' panel is open. */
  seeking: boolean;
  onFindFields: () => void;
  /** Phones: open the Pages sheet (wider screens have the rail). */
  onPages?: () => void;
  pagesOpen?: boolean;
  tool: Tool;
  onTool: (tool: Tool) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  zoom: number;
  fit: boolean;
  onZoom: (zoom: number) => void;
  onFit: () => void;
}) {
  const step = (dir: 1 | -1) => {
    const next =
      dir > 0
        ? ZOOM_STEPS.find((z) => z > zoom + 0.001)
        : [...ZOOM_STEPS].reverse().find((z) => z < zoom - 0.001);
    onZoom(next ?? (dir > 0 ? MAX_ZOOM : MIN_ZOOM));
  };
  return (
    <Strip>
      {TOOL_GROUPS.map((group, i) => (
        <div
          key={group.name}
          className="flex min-w-0 shrink-0 items-end sm:max-w-full"
        >
          {i > 0 && <Divider />}
          <Group name={group.name}>
            {group.tools.map((t) => {
              const b = SPEC[t];
              return (
                <ToolButton
                  key={t}
                  label={b.label}
                  icon={b.icon}
                  shortcut={b.key || undefined}
                  pressed={tool === t}
                  disabled={!toolAllowed(t, lock)}
                  reason={LOCKED_TOOL_REASON}
                  onClick={() => onTool(t)}
                />
              );
            })}
            {group.name === "Forms" && (
              // An action on the whole file, not a tool: nothing to place.
              <ToolButton
                label={FIND_FIELDS_LABEL}
                icon={ScanSearch}
                pressed={seeking}
                disabled={lock !== null}
                reason={LOCKED_TOOL_REASON}
                onClick={onFindFields}
                marker={{ "data-find-fields-button": "" }}
              />
            )}
          </Group>
        </div>
      ))}
      {onPages && (
        <>
          <Divider />
          <Group name="Pages">
            <ToolButton
              label="Pages"
              icon={Files}
              pressed={pagesOpen}
              onClick={onPages}
            />
          </Group>
        </>
      )}
      <Divider />
      <Group name="Find">
        <ToolButton
          label="Find & replace"
          icon={Replace}
          shortcut="Control+F"
          pressed={finding}
          disabled={lock !== null}
          reason={LOCKED_TOOL_REASON}
          onClick={onFind}
        />
      </Group>
      <Divider />
      <Group name="History">
        <ToolButton
          label="Undo"
          icon={Undo2}
          shortcut="Control+Z"
          disabled={!canUndo}
          onClick={onUndo}
        />
        <ToolButton
          label="Redo"
          icon={Redo2}
          shortcut="Control+Shift+Z"
          disabled={!canRedo}
          onClick={onRedo}
        />
      </Group>
      <Divider />
      <Group name="Zoom">
        <ToolButton
          label="Zoom out"
          icon={ZoomOut}
          showLabel={false}
          disabled={zoom <= MIN_ZOOM + 0.001}
          onClick={() => step(-1)}
        />
        <label className="sr-only" htmlFor="editor-zoom">
          Zoom
        </label>
        <select
          id="editor-zoom"
          value={fit ? "fit" : String(zoom)}
          onChange={(e) => {
            if (e.target.value === "fit") onFit();
            else onZoom(Number(e.target.value));
          }}
          className="border-line bg-canvas text-fg rounded-ctl tap tnum h-9 shrink-0 border px-1.5 text-xs"
        >
          <option value="fit">
            {fit ? `Fit width (${Math.round(zoom * 100)}%)` : "Fit width"}
          </option>
          {!fit && !ZOOM_STEPS.includes(zoom) && (
            <option value={String(zoom)}>{Math.round(zoom * 100)}%</option>
          )}
          {ZOOM_STEPS.map((z) => (
            <option key={z} value={String(z)}>
              {Math.round(z * 100)}%
            </option>
          ))}
        </select>
        <ToolButton
          label="Zoom in"
          icon={ZoomIn}
          showLabel={false}
          disabled={zoom >= MAX_ZOOM - 0.001}
          onClick={() => step(1)}
        />
        <ToolButton
          label="Fit width"
          icon={Maximize2}
          showLabel={false}
          pressed={fit}
          onClick={onFit}
        />
      </Group>
    </Strip>
  );
}
