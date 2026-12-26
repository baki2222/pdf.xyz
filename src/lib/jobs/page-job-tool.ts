/**
 * The pages whose job runs under another tool's name. Bank Statement to Excel
 * (2026-12-26) is Extract Tables' job with one setting on, so the worker, the
 * queue and the processors know one tool. A leaf: the panel reads it, and so
 * do the guards that ask which engine is behind a page.
 */
export const STATEMENT_SLUG = "bank-statement-to-excel";

const PAGE_JOB_TOOL: Readonly<Record<string, string>> = {
  [STATEMENT_SLUG]: "extract-tables",
};

/** Every page whose job runs as `tool`: its own, and those above. */
export function pagesOfJobTool(tool: string): string[] {
  return [
    tool,
    ...Object.keys(PAGE_JOB_TOOL).filter((slug) => jobToolOf(slug) === tool),
  ];
}

/** The tool name the worker is asked for by the page at `slug`. */
export function jobToolOf(slug: string): string {
  return PAGE_JOB_TOOL[slug] ?? slug;
}
