/**
 * What an engine is told when the process reading its file (`./deps`) gave
 * no answer. A leaf with no import, so an engine a page also loads can name
 * it. A file the reader could not READ is neither of these: the reader said
 * so, and the engine hears it as it always did.
 */

/** The limit it was ended at. The same file would meet it again: final. */
export type ReadStoppedAt = "timeout" | "out_of_memory";

export class ReadStoppedError extends Error {
  constructor(readonly at: ReadStoppedAt) {
    super(`the reader was ended: ${at}`);
    this.name = "ReadStoppedError";
  }
}

/** It died, or could not start. Not provably the file's fault: it may pass. */
export class ReaderCrashedError extends Error {
  constructor() {
    super("the reader stopped");
    this.name = "ReaderCrashedError";
  }
}
