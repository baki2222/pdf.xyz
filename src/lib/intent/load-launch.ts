/**
 * The launch that hands files from one tool to another, fetched on the click.
 * One place asks for it on behalf of every link on a tool page: webpack makes
 * a file per `import()` in the source, and every page's runtime lists them
 * all (2026-12-28). The workspace has its own, in its own page.
 */
export const loadLaunch = () => import("./launch");
