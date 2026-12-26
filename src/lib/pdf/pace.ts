/**
 * Lets everything else on the thread have its turn. A message does that and a
 * timer does not do it well: in a tab that is not in front a browser wakes a
 * timer about once a second, and later once a minute, so a file that took half
 * a second took a quarter of a minute when the reader looked at another tab.
 */
export const giveTurn = (): Promise<void> =>
  new Promise((next) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      next();
    };
    port2.postMessage(0);
  });

/** Counts work, and gives the page a turn when enough of it was done. */
export class Pace {
  private done = 0;
  constructor(private readonly every: number) {}
  due(units = 1): boolean {
    this.done += units;
    return this.done >= this.every;
  }
  async rest(): Promise<void> {
    this.done = 0;
    await giveTurn();
  }
}
