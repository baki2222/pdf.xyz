/**
 * A plain hint about a new password, for Protect PDF (audit protect-pdf#5,
 * 2026-12-06).
 *
 * Pure and local: it reads the password's length and the kinds of character
 * in it, returns a level and a sentence, and does nothing else. It never
 * blocks a run (the only floors are the job's, in `src/lib/jobs/pdf-security.ts`),
 * and nothing it computes is sent, stored or logged — the panel tests type a
 * canary password and check every request, analytics event, console call and
 * storage write for it.
 *
 * It is a rough guide, not a guarantee, and the sentences say no more than
 * that: length matters most, so the advice is always "longer". A long
 * password made of one repeated character is not long in any useful sense,
 * so fewer than {@link MIN_DISTINCT} different characters is weak whatever
 * the length.
 *
 * Nor is a password long when most of it is what people guess first
 * (review 2026-12-06: "Password123!", "1234567890123456" and
 * "qwertyuiopasdfgh" were all rated Strong). Before the length rules run,
 * {@link guessableLength} counts each predictable piece as ONE character:
 * a common password or word (also with @ for a, 0 for o and the like), a
 * year, a run like "abc", "123" or "987", a row of keys ("qwer", "asdf"),
 * and a repeat of what came just before ("abcabc", "7777"). It is a short
 * list of the patterns guessing tools try first, not a dictionary, and the
 * Strong sentence says only that: none of the patterns THIS page checks.
 */

export type PasswordStrength = "weak" | "fair" | "strong";

/** Below this many characters a password is weak, whatever it contains. */
export const WEAK_BELOW_CHARS = 8;
/** From this many characters, three kinds of character make it strong. */
export const STRONG_MIXED_CHARS = 12;
/** From this many characters a password is strong on length alone. */
export const STRONG_CHARS = 16;
/** Fewer different characters than this is weak at any length ("aaaa…"). */
export const MIN_DISTINCT = 5;

/**
 * Common passwords and the words they are built on, as people type them
 * (lower case; leet spellings are undone before matching). Four letters or
 * more, so a short one does not eat ordinary words. ("login" is left out:
 * the site has no accounts, and `account-honesty.test.ts` keeps the word
 * out of the code pages ship.)
 */
export const COMMON_PASSWORD_WORDS: readonly string[] = [
  "password",
  "pass",
  "letmein",
  "welcome",
  "admin",
  "iloveyou",
  "love",
  "monkey",
  "dragon",
  "sunshine",
  "princess",
  "football",
  "baseball",
  "soccer",
  "master",
  "shadow",
  "secret",
  "summer",
  "winter",
  "spring",
  "autumn",
  "hello",
  "freedom",
  "whatever",
  "trustno",
  "superman",
  "batman",
  "starwars",
  "computer",
  "qwerty",
  "asdf",
  "test",
  "user",
  "guest",
  "default",
  "changeme",
];

/** The rows of a keyboard, as a run along one is typed. */
const KEY_ROWS = ["1234567890", "qwertyuiop", "asdfghjkl", "zxcvbnm"];
/** A row run counts from this many keys ("qwe" is in too many words). */
const MIN_KEY_RUN = 4;
/** An alphabet or digit run counts from this many ("ab" is in every word). */
const MIN_SEQUENCE = 3;
/** The leet spellings undone before the word list is matched. */
const LEET: Record<string, string> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "@": "a",
  $: "s",
  "!": "i",
};

/**
 * The password's length once each predictable piece counts as one
 * character (see the module note). "Password123!" is 3: "Password", "123"
 * and "!". A passphrase of uncommon words keeps its whole length.
 */
export function guessableLength(password: string): number {
  // One slot per code point of the password, each lower-cased on its own, and
  // EVERY check below works in slots (verify 2026-12-06: the word, year,
  // key-row and repeat checks used UTF-16 positions, so after an emoji every
  // mark landed too far right and a listed word could rate Strong).
  // `password-strength.test.ts` runs each detector after two emoji.
  const lower = [...password].map((ch) => ch.toLowerCase());
  const n = lower.length;
  /** The slots from..to as one string, for comparing with plain text. */
  const span = (from: number, to: number) => lower.slice(from, to).join("");
  // piece[i]: the id of the predictable piece covering i, or -1.
  const piece = new Array<number>(n).fill(-1);
  let pieces = 0;
  const mark = (from: number, to: number) => {
    // A piece overlapping one already marked joins it.
    let id = -1;
    for (let i = from; i < to; i += 1) if (piece[i]! >= 0) id = piece[i]!;
    if (id < 0) id = pieces++;
    for (let i = from; i < to; i += 1) piece[i] = id;
  };
  // Common words, through their leet spellings (each word is ASCII, so one
  // slot per letter).
  const leet = lower.map((ch) => LEET[ch] ?? ch);
  for (const word of COMMON_PASSWORD_WORDS) {
    for (let at = 0; at + word.length <= n; at += 1)
      if (leet.slice(at, at + word.length).join("") === word)
        mark(at, at + word.length);
  }
  // Years: 1900 to 2099.
  for (let at = 0; at + 4 <= n; at += 1)
    if (/^(?:19|20)\d\d$/.test(span(at, at + 4))) mark(at, at + 4);
  // Alphabet and digit runs, up or down: "abc", "321".
  const code = (i: number) =>
    /^[a-z0-9]$/.test(lower[i] ?? "") ? lower[i]!.codePointAt(0)! : NaN;
  for (let i = 0; i < n;) {
    const step = code(i + 1) - code(i);
    let j = i + 1;
    if (step === 1 || step === -1)
      while (j + 1 < n && code(j + 1) - code(j) === step) j += 1;
    if (j - i + 1 >= MIN_SEQUENCE && (step === 1 || step === -1)) {
      mark(i, j + 1);
      i = j + 1;
    } else i += 1;
  }
  // Keyboard rows, either way along.
  const rows = KEY_ROWS.flatMap((row) => [row, [...row].reverse().join("")]);
  for (let i = 0; i < n; i += 1) {
    for (const row of rows) {
      let j = i;
      while (j < n && row.includes(span(i, j + 1))) j += 1;
      if (j - i >= MIN_KEY_RUN) mark(i, j);
    }
  }
  // A repeat of what came just before: "7777", "abcabc".
  for (let i = 1; i < n; i += 1) {
    for (let unit = 1; unit <= 6 && unit <= i && i + unit <= n; unit += 1) {
      if (span(i, i + unit) === span(i - unit, i)) {
        mark(i - unit, i + unit);
        break;
      }
    }
  }
  const plain = piece.filter((id) => id < 0).length;
  // Pieces that merged into a later one leave their id unused: count the ids
  // still standing.
  return plain + new Set(piece.filter((id) => id >= 0)).size;
}

/** How many of: lower case, upper case, digits, anything else. */
function characterKinds(password: string): number {
  let kinds = 0;
  if (/\p{Ll}/u.test(password)) kinds += 1;
  if (/\p{Lu}/u.test(password)) kinds += 1;
  if (/\p{Nd}/u.test(password)) kinds += 1;
  if (/[^\p{Ll}\p{Lu}\p{Nd}]/u.test(password)) kinds += 1;
  return kinds;
}

/** The level for a typed password; `null` when nothing is typed yet. */
export function passwordStrength(password: string): PasswordStrength | null {
  const chars = [...password];
  if (chars.length === 0) return null;
  const distinct = new Set(chars).size;
  const kinds = characterKinds(password);
  // The length that counts: predictable pieces as one character each.
  const length = guessableLength(password);
  if (length < WEAK_BELOW_CHARS || distinct < MIN_DISTINCT) return "weak";
  if (length < STRONG_MIXED_CHARS && kinds <= 1) return "weak";
  if (length >= STRONG_CHARS || (length >= STRONG_MIXED_CHARS && kinds >= 3)) {
    return "strong";
  }
  return "fair";
}

/** What the page says for each level. */
export const PASSWORD_STRENGTH_HINT: Record<PasswordStrength, string> = {
  weak: "Weak password: easy to guess. A longer one is much safer, such as a short sentence of four or more words.",
  fair: "Fair password. A few more words or characters would make it stronger.",
  strong:
    "Strong password: it is long and has none of the common words or patterns this page checks for.",
};

/** The sentence for a typed password, or `""` when nothing is typed. */
export function passwordStrengthHint(password: string): string {
  const level = passwordStrength(password);
  return level ? PASSWORD_STRENGTH_HINT[level] : "";
}
