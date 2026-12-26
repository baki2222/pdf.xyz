import { createHash } from "node:crypto";

/** A name, its letters written plainly or as "#" and two digits. */
const NAME = "/((?:[A-Za-z]|#[0-9A-Fa-f]{2})+)";
const isName = (spelled: string | undefined, name: string) =>
  spelled?.replace(/#(..)/g, (_, code: string) =>
    String.fromCharCode(parseInt(code, 16)),
  ) === name;

/**
 * What "What was signed is unchanged" rests on, looked up a second time and
 * with nothing of the checker: the bytes as text, and Node's own digests.
 *
 * It returns where the signed bytes of each signature end, for the ones whose
 * range starts at byte 0, leaves out one gap that is the hex digits of a
 * /Contents and nothing more, and has its digest in that value. It does not
 * ask if the signature over that digest is good: openssl made it.
 */
export function signedEnds(bytes: Uint8Array): Set<number> {
  const file = Buffer.from(bytes);
  const text = file.toString("latin1");
  const ends = new Set<number>();
  for (const m of text.matchAll(
    new RegExp(`${NAME}\\s*\\[\\s*0\\s+(\\d+)\\s+(\\d+)\\s+(\\d+)\\s*\\]`, "g"),
  )) {
    const [first, second, length] = m.slice(2).map(Number) as [
      number,
      number,
      number,
    ];
    const end = second + length;
    if (!isName(m[1], "ByteRange") || end > file.length || second <= first)
      continue;
    // The brackets can be signed or not.
    const from = text[first] === "<" ? first : first - 1;
    const to = text[second - 1] === ">" ? second : second + 1;
    if (!/^<[0-9A-Fa-f]*>$/.test(text.slice(from, to))) continue;
    const key = new RegExp(`${NAME}\\s*(%[^\\n]*\\n\\s*)?$`).exec(
      text.slice(from - 40, from),
    );
    if (!isName(key?.[1], "Contents")) continue;
    const value = text.slice(from + 1, to - 1).toLowerCase();
    const known = ["sha256", "sha384", "sha512"].some((name) =>
      value.includes(
        createHash(name)
          .update(file.subarray(0, first))
          .update(file.subarray(second, end))
          .digest("hex"),
      ),
    );
    if (known) ends.add(end);
  }
  return ends;
}
