"use client";

import { useEffect, useState } from "react";
import type { FieldPlaces } from "@/lib/pdf/field-places";
import type { FormFieldInfo } from "@/lib/pdf/forms";

/**
 * What each row is called and where its box is (finding forms-3,
 * 2026-12-28). `null` while the pages are read; `failed` leaves the rows as
 * they are, named by the form's own words or the stored name.
 */
export function useFieldPlaces(
  bytes: Uint8Array,
  fields: readonly FormFieldInfo[],
  names: Record<string, string>,
) {
  const [state, setState] = useState<{
    places: FieldPlaces | null;
    labels: Record<string, string>;
    failed: boolean;
  }>({ places: null, labels: names, failed: false });
  useEffect(() => {
    const gone = new AbortController();
    void (async () => {
      const [{ readFieldPlaces }, { rowLabels }] = await Promise.all([
        import("@/lib/pdf/field-places"),
        import("@/lib/pdf/field-labels"),
      ]);
      const named = new Set(fields.filter((f) => f.label).map((f) => f.name));
      const places = await readFieldPlaces(bytes, { named });
      if (gone.signal.aborted) return;
      setState((s) => ({ ...s, places }));
      const labels = rowLabels(fields, await places.printed(gone.signal));
      if (!gone.signal.aborted) setState((s) => ({ ...s, labels }));
    })().catch(() => {
      if (!gone.signal.aborted) setState((s) => ({ ...s, failed: true }));
    });
    return () => gone.abort();
  }, [bytes, fields]);
  return state;
}
