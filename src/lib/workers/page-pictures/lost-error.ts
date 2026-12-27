/**
 * What the runners throw for a copy without one of its pictures. No import, so
 * that the engines, which are free of Node, can ask for it.
 */

/** The copy lacks a picture. Not about the worker: the same file loses it again. */
export class PictureLostError extends Error {
  constructor(
    /** The first page seen without it, counted from 1. */
    readonly page: number,
  ) {
    super(`page ${page}: picture missing from the copy`);
    this.name = "PictureLostError";
  }
}
