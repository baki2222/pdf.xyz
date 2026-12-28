import type { ReactNode } from "react";
import Link from "next/link";
import { TriangleAlert } from "lucide-react";
import { formAnswersNote } from "@/lib/pdf/form-answers";

/** What is missing from a result, or may be wrong in it. */
export function LossNote({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <div
      role="status"
      className="border-warn/40 bg-warn/10 text-warn rounded-panel flex items-start gap-3 border px-4 py-3.5 text-sm"
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <p className="leading-relaxed">{children}</p>
    </div>
  );
}

/** The answers of a filled form that were left out, and the way to keep them. */
export function FormAnswersNote({
  count,
  madeFile,
}: {
  count: number;
  madeFile?: boolean;
}) {
  const answers = formAnswersNote(count, madeFile);
  return (
    <LossNote>
      {answers && (
        <>
          {answers}{" "}
          <Link
            href="/tools/flatten-pdf"
            className="font-semibold underline underline-offset-2"
          >
            Open Flatten PDF
          </Link>
        </>
      )}
    </LossNote>
  );
}
