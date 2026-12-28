/**
 * `./page-tree`, asked for in this one place. Seven files asked for it
 * themselves, and webpack made several files of it, each without what that
 * asker already had, all listed in every page's runtime (2026-12-28).
 */
export const loadPageTree = () => import("./page-tree");
