"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { TriangleAlert } from "lucide-react";
import {
  viewerRectToContent,
  type ExportFrame,
} from "@/lib/pdf/editor/geometry";
import {
  fromStart,
  pushLines,
  writtenWidth,
  type PushedLine,
  type RunsOver,
} from "@/lib/pdf/editor/line-push";
import type {
  EditorObject,
  LineMate,
  TextEditObject,
} from "@/lib/pdf/editor/model";
import type { TextRun } from "@/lib/pdf/editor/runs";
import { CSS_FONT_STACK, needsUnicodeFace } from "@/lib/pdf/editor/text";
import type { EditorState } from "./editor-state";
import type { TextKit } from "./measure";
import { isParagraph } from "./paragraph-editor";

/**
 * The rest of a line that was made longer, on screen: where
 * `lib/pdf/editor/line-push` says that the file will have it, and in words
 * where there is no room for it.
 */

const NOTHING: PushedLine = { edits: new Map(), mates: [], over: new Map() };

const isLine = (o: EditorObject): o is TextEditObject =>
  o.kind === "textedit" && !isParagraph(o);

const slide = (angle: number, by: number) => {
  const turn = (angle * Math.PI) / 180;
  return { x: by * Math.cos(turn), y: by * Math.sin(turn) };
};

/** The edited lines of the document as they are now, with what is being typed. */
function linesNow({ objects, editing }: EditorState): TextEditObject[] {
  const list = objects.filter(
    (o): o is TextEditObject => isLine(o) && !editing?.replaces?.includes(o.id),
  );
  if (!editing || !isLine(editing.base) || editing.laid) return list;
  const { base, id, text } = editing;
  return list.some((o) => o.id === id)
    ? list.map((o) => (o.id === id ? { ...o, text } : o))
    : [...list, { ...base, text }];
}

export interface PushedLines {
  /** Those of one page. */
  on(page: number): PushedLine;
  /** An edited line where its words are now. Anything else as it is. */
  placed<T extends EditorObject>(obj: T): T;
  /** A piece of the page's text where it is now. */
  run(run: TextRun): TextRun;
  over(id: string): RunsOver | undefined;
  /** Every edit that has no room, in the order of the pages. */
  all: { edit: TextEditObject; over: RunsOver }[];
}

export function usePushedLines(
  state: EditorState,
  kit: TextKit | null,
  frames: readonly ExportFrame[] | null,
): PushedLines {
  const { objects, editing } = state;
  // eslint-disable-next-line react-hooks/exhaustive-deps -- only these two of it
  const lines = useMemo(() => linesNow(state), [objects, editing]);
  const words = lines.flatMap((e) => [
    e.text,
    ...(e.line?.after.map((m) => m.str) ?? []),
  ]);
  useEffect(() => {
    if (kit) for (const w of words) kit.request(w);
  });
  return useMemo(() => {
    const byPage = new Map<number, PushedLine>();
    if (kit && frames)
      for (const page of new Set(lines.map((e) => e.page))) {
        const frame = frames[page];
        if (!frame) continue;
        byPage.set(
          page,
          pushLines(
            lines.filter((e) => e.page === page),
            (e) => writtenWidth(e as TextEditObject, e.text, kit.faceWidth),
            objects.flatMap((o) =>
              o.kind === "redact" && o.page === page
                ? [viewerRectToContent(o, frame)]
                : [],
            ),
          ),
        );
      }
    const on = (page: number) => byPage.get(page) ?? NOTHING;
    return {
      on,
      placed: (obj) => {
        const by = on(obj.page).edits.get(obj.id);
        if (!by || obj.kind !== "textedit") return obj;
        const { x, y } = slide(obj.angle, by);
        return {
          ...obj,
          x: obj.x + x,
          y: obj.y + y,
          baseX: obj.baseX + x,
          baseY: obj.baseY + y,
        };
      },
      run: (run) => {
        const [, , , , e, f] = run.transform;
        const by = on(run.page).mates.find(
          ({ mate: { transform: t } }) => t[4] === e && t[5] === f,
        )?.by;
        if (!by) return run;
        const { x, y } = slide(run.angle, by);
        return {
          ...run,
          rect: { ...run.rect, x: run.rect.x + x, y: run.rect.y + y },
        };
      },
      over: (id) => {
        for (const p of byPage.values())
          if (p.over.has(id)) return p.over.get(id);
      },
      all: lines
        .flatMap((edit) => {
          const over = on(edit.page).over.get(edit.id);
          return over ? [{ edit, over }] : [];
        })
        .sort((a, b) => a.edit.page - b.edit.page),
    };
  }, [lines, objects, kit, frames]);
}

const turned = ({ angle, baseX, baseY }: TextEditObject) =>
  Math.abs(angle) > 0.01 ? `rotate(${angle} ${baseX} ${baseY})` : undefined;

/** The colour that most of these pixels have, as CSS. */
export function commonColour(rgba: ArrayLike<number>): string {
  const counts = new Map<string, number>();
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const key = `rgb(${rgba[i]}, ${rgba[i + 1]}, ${rgba[i + 2]})`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let best = "#ffffff";
  let most = 0;
  for (const [key, n] of counts) if (n > most) [best, most] = [key, n];
  return best;
}

/**
 * The colour the page has under a box of words, from its picture. White words
 * in a dark band of a table were white on white under a white cover, the ones
 * that only moved among them.
 */
function groundUnder(rect: SVGRectElement): string | null {
  const page = rect.closest("[data-editor-page]");
  const canvas = page?.querySelector<HTMLCanvasElement>(
    "[data-page-raster] canvas",
  );
  const m = canvas && rect.getCTM();
  const wide = m && rect.ownerSVGElement?.width.baseVal.value;
  if (!wide) return null;
  const box = rect.getBBox();
  const corners = [
    [box.x, box.y],
    [box.x + box.width, box.y],
    [box.x, box.y + box.height],
    [box.x + box.width, box.y + box.height],
  ].map(([x, y]) => [
    ((m.a * x! + m.c * y! + m.e) * canvas.width) / wide,
    ((m.b * x! + m.d * y! + m.f) * canvas.width) / wide,
  ]);
  const xs = corners.map((c) => c[0]!);
  const ys = corners.map((c) => c[1]!);
  const x0 = Math.max(0, Math.floor(Math.min(...xs)));
  const y0 = Math.max(0, Math.floor(Math.min(...ys)));
  const w = Math.min(canvas.width, Math.ceil(Math.max(...xs))) - x0;
  const h = Math.min(canvas.height, Math.ceil(Math.max(...ys))) - y0;
  if (w < 1 || h < 1) return null;
  const data = canvas.getContext("2d")?.getImageData(x0, y0, w, h).data;
  return data ? commonColour(data) : null;
}

/** Paper over words of the page's picture, in the colour that is round them. */
function Cover(box: { x: number; y: number; width: number; height: number }) {
  const ref = useRef<SVGRectElement>(null);
  const [ground, setGround] = useState<string | null>(null);
  // Read once: the picture may come a moment after the words, and after that
  // it is only drawn larger or smaller.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- until it is found
  useEffect(() => {
    if (ground || !ref.current) return;
    const found = groundUnder(ref.current);
    if (found) setGround(found);
  });
  return <rect ref={ref} data-cover="" {...box} fill={ground ?? "#ffffff"} />;
}

/**
 * Under everything that is placed on a page: paper over the old words of its
 * edited lines (the picture of the page shows them until the file is made),
 * and the words that were moved along.
 */
export function LinesUnder({
  lines,
  pushed: { mates },
  kit,
}: {
  /** The page's edited lines, where the page has them. */
  lines: readonly EditorObject[];
  pushed: PushedLine;
  kit: TextKit;
}) {
  const own = lines.filter(isLine);
  const moved = mates.flatMap(({ head, mate, by }) => {
    const edit = own.find((e) => e.id === head.id);
    return edit ? [{ edit, mate, by }] : [];
  });
  const pad = (size: number) => Math.max(0.5, size * 0.06);
  return (
    <g pointerEvents="none">
      {own.map((e) => (
        <Cover
          key={e.id}
          x={e.x - pad(e.size)}
          y={e.y - pad(e.size)}
          width={e.width + pad(e.size) * 2}
          height={e.height + pad(e.size) * 2}
        />
      ))}
      {moved.map(({ edit, mate }) => {
        const [, up] = fromStart(edit.run, mate);
        return (
          <g key={mate.transform.join()} transform={turned(edit)}>
            <Cover
              x={edit.baseX + mate.from - pad(mate.size)}
              y={edit.baseY - up - mate.size * 0.92 - pad(mate.size)}
              width={mate.to - mate.from + pad(mate.size) * 2}
              height={mate.size * 1.14 + pad(mate.size) * 2}
            />
          </g>
        );
      })}
      {moved.map(({ edit, mate, by }) => (
        <g key={mate.transform.join()} transform={turned(edit)}>
          <MovedWords
            mate={mate}
            x={edit.baseX + mate.from + by}
            y={edit.baseY - fromStart(edit.run, mate)[1]}
            kit={kit}
          />
        </g>
      ))}
    </g>
  );
}

function MovedWords({
  mate,
  x,
  y,
  kit,
}: {
  mate: LineMate;
  x: number;
  y: number;
  kit: TextKit;
}) {
  const unicode = needsUnicodeFace(mate.str);
  return (
    <text
      data-moved-words=""
      x={x}
      y={y}
      textLength={Math.max(0.1, mate.to - mate.from)}
      lengthAdjust="spacingAndGlyphs"
      fontFamily={
        unicode
          ? kit.family(
              { ...mate, kind: "text", align: "left", lineHeight: 1 } as never,
              mate.str,
            )
          : CSS_FONT_STACK[mate.font]
      }
      fontSize={mate.size}
      fontWeight={!unicode && mate.bold ? 700 : 400}
      fontStyle={!unicode && mate.italic ? "italic" : "normal"}
      fill={mate.color}
      opacity={mate.opacity}
      style={{ whiteSpace: "pre", fontKerning: "none" }}
    >
      {mate.str.trim()}
    </text>
  );
}

const SAID: Record<RunsOver, string> = {
  words: "Runs over the words after it. This line has no room to move them.",
  page: "Runs off the page.",
  box: "Runs under a redaction box. Apply is refused until one of them goes.",
};

/** For one edit: over its box while it is typed, and in the panel. */
export function OverWarning({ over }: { over: RunsOver | undefined }) {
  return (
    over && (
      <span
        data-line-warning={over}
        className="text-warn flex gap-1.5 text-[11px] leading-snug"
      >
        <TriangleAlert className="mt-0.5 size-3 shrink-0" aria-hidden />
        {SAID[over]}
      </span>
    )
  );
}

const MANY: Record<RunsOver, (n: number) => string> = {
  words: (n) =>
    n === 1
      ? "1 edited line runs over the words after it. It has no room to move them, and is saved as you see it. Shorter words avoid that."
      : `${n} edited lines run over the words after them. They have no room to move them, and are saved as you see them. Shorter words avoid that.`,
  page: (n) =>
    n === 1
      ? "1 edited line runs off the page."
      : `${n} edited lines run off the page.`,
  box: (n) =>
    `${n === 1 ? "1 edited line runs" : `${n} edited lines run`} under a redaction box. Apply is refused until the edit or the box goes.`,
};

/** Above Apply, for as long as an edited line is longer than its room. */
export function OverNotice({
  all,
  onShow,
}: {
  all: PushedLines["all"];
  onShow: (edit: TextEditObject) => void;
}) {
  const [next, setNext] = useState(0);
  // The status is inside a box of its own: the editor's one status line is its
  // direct child, and the specs find it by that.
  return (
    <div>
      <div role="status">
        {all.length > 0 && (
          <p
            data-lines-over={all.length}
            className="border-line bg-panel rounded-panel text-fg border px-3.5 py-2 text-xs"
          >
            {(["words", "page", "box"] as const).map((kind) => {
              const n = all.filter((o) => o.over === kind).length;
              return n > 0 && `${MANY[kind](n)} `;
            })}
            <button
              type="button"
              onClick={() => {
                onShow(all[next % all.length]!.edit);
                setNext((next + 1) % all.length);
              }}
              className="tap-y font-semibold underline underline-offset-2"
            >
              {all.length === 1 ? "Show it" : "Show the next one"}
            </button>
          </p>
        )}
      </div>
    </div>
  );
}
