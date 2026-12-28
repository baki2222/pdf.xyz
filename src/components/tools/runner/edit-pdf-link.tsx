"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { isPlainClick } from "@/lib/intent/links";
import { loadLaunch } from "@/lib/intent/load-launch";

const HREF = "/tools/edit-pdf";

/**
 * "Open it in Edit PDF", with the file: for the tools whose work a visitor
 * may want to do on the page itself (Fill Forms, Redact PDF; findings
 * forms-3 and forms-4, 2026-12-28). The file goes as it was added, through
 * the one launch every hand-off uses. Unsaved work here is asked about by the
 * page's own link guard (`use-unsaved-guard.ts`), which sees every link press
 * first; asked by the launch as well, the visitor had to agree twice
 * (attacker finding, 2026-12-28). A click for a new tab is the plain link. The launch loads on the
 * click, like a remedy's (`remedy-link.tsx`).
 */
export function EditPdfLink({
  file,
  fromSlug,
  children,
}: {
  file: File;
  /** The tool this is on: Edit PDF says where the file came from. */
  fromSlug: string;
  children: string;
}) {
  const router = useRouter();
  const [going, setGoing] = useState(false);
  return (
    <Link
      href={HREF}
      aria-busy={going || undefined}
      onClick={async (event) => {
        if (!isPlainClick(event)) return;
        event.preventDefault();
        if (going) return;
        setGoing(true);
        try {
          const { launchWithFiles } = await loadLaunch();
          const result = await launchWithFiles({
            toolSlug: "edit-pdf",
            files: [file],
            origin: { kind: "opened", fromSlug },
            suggestion: { source: "hint", rank: 1 },
            router,
          });
          // Storage refused the file: the page there asks for it.
          if (result === "failed") router.push(HREF);
        } finally {
          setGoing(false);
        }
      }}
      className="text-fg font-medium underline underline-offset-2"
    >
      {children}
    </Link>
  );
}
