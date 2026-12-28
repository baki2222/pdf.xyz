import type { Job } from "@/lib/jobs/types";

/**
 * What an HTML or Webpage to PDF job says beside its download when the page
 * was too long to print with tags (`job.results.print`), or null. Only a
 * webpage's PDF has bookmarks to lose: Chromium makes them from the tags.
 */
export function untaggedSentence(
  job: Job | undefined,
  webpage: boolean,
): string | null {
  if (!job?.results?.print?.untagged) return null;
  return `This page is very long, so its PDF was made without the tags a screen reader uses to find headings and tables${webpage ? ", and without bookmarks" : ""}.`;
}
