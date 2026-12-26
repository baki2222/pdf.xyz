// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { signedEnds } from "@/tests/signature-claim";
import { ANSWERS, CRAFTED } from "@/tests/signature-crafted";
import { signedPdf } from "@/tests/signature-value-pdf";
import { checkSignatures, type SignatureReport } from "./check";

/**
 * What the check says is about bytes, so it has to be true of a file however
 * that file is built: every file in {@link CRAFTED} has the same answer, and
 * the one of each in {@link ANSWERS} follows from the bytes alone.
 *
 * {@link signedEnds} looks the claim up a second time, with none of the
 * checker's code.
 */
const FOLDER = join(process.cwd(), "src/tests/fixtures/signed-pdf");
const FIXTURES = readdirSync(FOLDER)
  .filter((name) => name.endsWith(".pdf"))
  .map((name) => name.slice(0, -4));
const load = (name: string) =>
  new Uint8Array(readFileSync(join(FOLDER, `${name}.pdf`)));

const read = async (bytes: Uint8Array): Promise<SignatureReport[]> => {
  let result = await checkSignatures(bytes);
  if (result.kind === "wrong-password")
    result = await checkSignatures(bytes, "open-signed-test");
  if (result.kind !== "checked") throw new Error(result.kind);
  return result.check.signatures;
};
const verdicts = async (bytes: Uint8Array) =>
  (await read(bytes)).map((s) => `${s.outcome}: ${s.reason.code}`);

/** The statements about `bytes` that the second look does not confirm. */
async function unproved(bytes: Uint8Array): Promise<string[]> {
  const ends = signedEnds(bytes);
  return (await read(bytes))
    .filter((s) => s.outcome === "intact" || s.outcome === "added")
    .filter(
      (s) =>
        !ends.has(s.covered!) ||
        (s.outcome === "intact") !== (s.covered === bytes.length),
    )
    .map((s) => `${s.outcome} up to ${s.covered} of ${bytes.length}`);
}

describe("a signed file, however it is built", () => {
  it("there are a few of each kind", () => {
    expect(CRAFTED.length).toBeGreaterThan(20);
    expect(Object.keys(ANSWERS).length).toBeGreaterThan(18);
  });

  it.each(CRAFTED)("%s", async (_, make) => {
    const bytes = make();
    expect(await verdicts(bytes)).toEqual(["intact: covers-file"]);
    expect(await unproved(bytes)).toEqual([]);
    // One more byte, and one other byte.
    const more = new Uint8Array([...bytes, 10]);
    expect(await verdicts(more)).toEqual(["added: added"]);
    expect(await unproved(more)).toEqual([]);
    const other = bytes.slice();
    other[other.length - 1] = 32;
    expect(await verdicts(other)).toEqual(["changed: content"]);
  });
});

describe("a crafted file with an answer of its own", () => {
  it.each(Object.entries(ANSWERS))(
    "%s",
    async (_, { make, says, unread = false, prepared = 0 }) => {
      const bytes = make();
      const result = await checkSignatures(bytes);
      if (result.kind !== "checked") throw new Error(result.kind);
      const { check } = result;
      expect(
        check.signatures.map((s) => `${s.outcome}: ${s.reason.code}`),
      ).toEqual(says);
      expect([check.unread, check.prepared]).toEqual([unread, prepared]);
      expect(await unproved(bytes)).toEqual([]);
    },
  );
});

describe("the second look", () => {
  it("confirms what is said of the files other programs signed", async () => {
    const not: string[] = [];
    let said = 0;
    for (const name of FIXTURES) {
      const bytes = load(name);
      if ((await unproved(bytes)).length > 0) not.push(name);
      said += (await read(bytes)).filter((s) =>
        ["intact", "added"].includes(s.outcome),
      ).length;
    }
    expect(said).toBeGreaterThan(50);
    // It has no digest in its value: the signature is over the file itself.
    expect(not).toEqual(["no-attributes"]);
  });

  it("sees what is wrong by itself", () => {
    expect(signedEnds(load("rsa-sha256")).size).toBe(1);
    expect(signedEnds(load("two-signatures")).size).toBe(2);
    for (const name of [
      "altered-text",
      "gap-too-wide",
      "not-from-zero",
      "range-past-end",
      "blank-line-in-front",
    ])
      expect(signedEnds(load(name)).size, name).toBe(0);
  });
});

/**
 * Why there is no shorter word than "What was signed is unchanged". The hex
 * digits of a value can be written in large or small letters, so there is no
 * signed file of which no byte can be another one.
 */
describe("the signature's own value", () => {
  it("is hex digits and nothing between them, or no answer is given", async () => {
    const bytes = signedPdf();
    const end = Buffer.from(bytes).toString("latin1").lastIndexOf("0>");
    const last = async (sign: string) => {
      const other = bytes.slice();
      other[end] = sign.charCodeAt(0);
      return verdicts(other);
    };
    expect(await last("0")).toEqual(["intact: covers-file"]);
    expect(await last("f")).toEqual(["intact: covers-file"]);
    expect(await last(" ")).toEqual(["unchecked: range"]);
    // Such a text does not read at all.
    for (const sign of ["%", "("])
      expect(await last(sign)).toEqual(["unchecked: damaged"]);
  });

  it("can be written in another way, and what was signed is still that", async () => {
    for (const bytes of [signedPdf({ bound: true }), load("rsa-sha256")]) {
      const text = Buffer.from(bytes).toString("latin1");
      const value = /\/Contents\s*<([0-9a-fA-F]+)>/.exec(text)!;
      const at =
        value.index + value[0].indexOf(value[1]!) + value[1]!.search(/[a-f]/);
      const other = bytes.slice();
      other[at]! ^= 0x20;
      expect(other).not.toEqual(bytes);
      expect(await verdicts(other)).toEqual(["intact: covers-file"]);
      expect(await unproved(other)).toEqual([]);
    }
  });
});
