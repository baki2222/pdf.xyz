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
  if (chars.length < WEAK_BELOW_CHARS || distinct < MIN_DISTINCT) return "weak";
  if (chars.length < STRONG_MIXED_CHARS && kinds <= 1) return "weak";
  if (
    chars.length >= STRONG_CHARS ||
    (chars.length >= STRONG_MIXED_CHARS && kinds >= 3)
  ) {
    return "strong";
  }
  return "fair";
}

/** What the page says for each level. */
export const PASSWORD_STRENGTH_HINT: Record<PasswordStrength, string> = {
  weak: "Weak password: easy to guess. A longer one is much safer, such as a short sentence of four or more words.",
  fair: "Fair password. A few more words or characters would make it stronger.",
  strong: "Strong password: long passwords like this are much harder to guess.",
};

/** The sentence for a typed password, or `""` when nothing is typed. */
export function passwordStrengthHint(password: string): string {
  const level = passwordStrength(password);
  return level ? PASSWORD_STRENGTH_HINT[level] : "";
}
