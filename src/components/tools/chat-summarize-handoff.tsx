"use client";

import { useState, type MouseEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Loader2 } from "lucide-react";
import { HANDOFF_MAX_TOTAL_BYTES } from "@/lib/handoff/record";
import { launchWithFiles } from "@/lib/intent/launch";
import { isPlainClick, toolHref } from "@/lib/intent/links";
import { confirmLeave } from "@/lib/intent/unsaved";
import { useToolRun } from "./runner/tool-context";

/**
 * Chat with PDF's way to a summary (audit chat-with-pdf#6): one press opens
 * Summarize PDF with the PDF already in it, through the hand-off every tool
 * uses (`launchWithFiles`). The file stays in this browser until the person
 * presses Run there; no question is asked and no allowance is spent here.
 *
 * Its own chunk, fetched when a PDF is chosen. The origin is "opened": what
 * travels is the PDF as it was opened, not a result of the chat, whose own
 * output is a ZIP of the answer.
 */
const TARGET = { slug: "summarize-pdf", name: "Summarize PDF" } as const;

export const CHAT_SUMMARIZE_LABEL = "Summarize this PDF";
export const CHAT_SUMMARIZE_NOTE =
  "Opens it in Summarize PDF. Your questions and answers stay behind, so download them first if you want them.";

export function ChatSummarizeHandoff({
  file,
  busy,
}: {
  file: File;
  /** A question is being answered: leaving now would lose the answer. */
  busy: boolean;
}) {
  // Outside a tool page there is no router to go anywhere with.
  const run = useToolRun();
  return run && file.size <= HANDOFF_MAX_TOTAL_BYTES ? (
    <SummarizeLink file={file} busy={busy} trail={run.trail} />
  ) : null;
}

function SummarizeLink({
  file,
  busy,
  trail,
}: {
  file: File;
  busy: boolean;
  trail: readonly string[];
}) {
  const router = useRouter();
  const [launching, setLaunching] = useState(false);
  const [failed, setFailed] = useState(false);

  const open = async (event: MouseEvent<HTMLAnchorElement>) => {
    if (busy) return event.preventDefault();
    if (!isPlainClick(event)) return;
    event.preventDefault();
    if (launching) return;
    setFailed(false);
    setLaunching(true);
    const result = await launchWithFiles({
      toolSlug: TARGET.slug,
      files: [file],
      origin: { kind: "opened", fromSlug: "chat-with-pdf" },
      trail: [...trail],
      suggestion: { source: "continue", rank: 1 },
      router,
      confirmLeave,
    });
    if (result === "failed") setFailed(true);
    if (result !== "carried") setLaunching(false);
  };

  return (
    <div data-chat-summarize="" className="flex flex-col items-start gap-1">
      <a
        href={toolHref(TARGET.slug)}
        onClick={(event) => void open(event)}
        aria-disabled={busy || undefined}
        aria-busy={launching || undefined}
        className="border-line bg-panel text-fg hover:border-line-strong rounded-ctl inline-flex min-h-10 items-center gap-2 border px-3.5 py-2 text-sm font-medium transition-colors aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
      >
        {CHAT_SUMMARIZE_LABEL}
        {launching ? (
          <Loader2 className="text-muted size-4 animate-spin" aria-hidden />
        ) : (
          <ArrowRight className="text-faint size-4" aria-hidden />
        )}
      </a>
      <p className="text-muted text-xs leading-relaxed">
        {CHAT_SUMMARIZE_NOTE}
      </p>
      {failed && (
        <p role="alert" className="text-warn text-xs leading-relaxed">
          This browser&apos;s storage is unavailable, so the file could not be
          carried over. Open{" "}
          <a
            href={toolHref(TARGET.slug)}
            className="text-fg font-medium underline underline-offset-2"
          >
            {TARGET.name}
          </a>{" "}
          and add it there.
        </p>
      )}
    </div>
  );
}
