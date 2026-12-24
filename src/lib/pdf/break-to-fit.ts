/** A mark stays on its letter, and a letter after a virama stays joined. */
const STAYS = /^[\p{M}\u200c\u200d]/u;
const JOINS_NEXT = /[\u094d\u09cd]\u200d?$/u;

/**
 * `word` in pieces at most `room` wide, each as long as it can be; the first
 * one may have less room (`first`). One letter always goes in.
 *
 * To measure a piece is to shape all of it, so the end of a line is looked for
 * by halving, not letter by letter: a Bengali line of 134 characters without a
 * space was measured 134 times, and a hundred such lines held the page for two
 * minutes (2026-12-24). The search starts at the length a line has on average.
 */
export function breakToFit(
  word: string,
  measure: (text: string) => number,
  room: number,
  first = room,
): string[] {
  const wide = measure(word);
  if (wide <= first) return [word];
  const letters: string[] = [];
  for (const char of word) {
    const last = letters.length - 1;
    if (last >= 0 && (STAYS.test(char) || JOINS_NEXT.test(letters[last]!)))
      letters[last] += char;
    else letters.push(char);
  }
  const pieces: string[] = [];
  let at = 0;
  while (at < letters.length) {
    const limit = at === 0 ? first : room;
    const left = letters.length - at;
    const piece = (count: number) => letters.slice(at, at + count).join("");
    // `most` fits, `over` does not.
    let most = 1;
    let over = left + 1;
    let ask = Math.floor((letters.length * limit) / wide);
    let known = false;
    for (let step = 1; over - most > 1; step *= 2) {
      ask = Math.min(Math.max(ask, most + 1), over - 1);
      const fits = measure(piece(ask)) <= limit;
      if (fits) most = ask;
      else over = ask;
      // Outward from the guess in growing steps until the end lies between two
      // places that were measured, then halfway between those.
      known ||= fits ? over <= left : most > 1;
      ask = known ? (most + over) >> 1 : ask + (fits ? step : -step);
    }
    pieces.push(piece(most));
    at += most;
  }
  return pieces;
}
