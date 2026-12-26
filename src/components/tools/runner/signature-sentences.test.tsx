// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkSignatures,
  MAX_SIGNATURES,
  type Outcome,
  type Reason,
  type SignatureCheckResult,
} from "@/lib/pdf/signature-check/check";
import * as copy from "@/lib/pdf/signature-check/copy";
import { withAppRouter } from "@/tests/app-router";
import {
  certificate,
  formWithBox,
  signedAgain,
  signedInStream,
  signedPdf,
} from "@/tests/signature-value-pdf";
import { SignatureReport } from "./signature-report";

/**
 * Every sentence the report can show, with two files: one that gets it, and
 * one that is nearly the same and must not. The files go through the real
 * check, and the text is what the page draws.
 *
 * The table is complete by itself: a reason or an outcome without files is a
 * type error, and a constant of `copy.ts` that no row names fails below.
 */
type Make = () => Uint8Array;
interface Row {
  readonly text: string | RegExp;
  readonly shown: Make;
  readonly not: Make;
}

const fixture =
  (name: string): Make =>
  () =>
    new Uint8Array(
      readFileSync(
        join(process.cwd(), "src/tests/fixtures/signed-pdf", `${name}.pdf`),
      ),
    );
const good = fixture("rsa-sha256");
const more = fixture("added-comment");
const NONE = fixture("no-signature");
const row = (
  text: Row["text"],
  shown: string | Make,
  not: string | Make,
): Row => ({
  text,
  shown: typeof shown === "string" ? fixture(shown) : shown,
  not: typeof not === "string" ? fixture(not) : not,
});

/** The file with `from` written over by `to`, at its last place. */
const swapped = (make: Make, from: string, to: string): Make => {
  return () => {
    const text = Buffer.from(make()).toString("latin1");
    const at = text.lastIndexOf(from);
    if (at < 0 || from.length !== to.length) throw new Error(from);
    return new Uint8Array(
      Buffer.from(
        text.slice(0, at) + to + text.slice(at + from.length),
        "latin1",
      ),
    );
  };
};
/** Text put in at the start of an object: what a program that saves does. */
const longer = (make: Make, at: string, more: string): Make => {
  return () => {
    const text = Buffer.from(make()).toString("latin1");
    if (!text.includes(at)) throw new Error(at);
    return new Uint8Array(Buffer.from(text.replace(at, more + at), "latin1"));
  };
};
/** A box with a value in it that is no signature. */
const junk = () => signedPdf(() => Buffer.from("words"));
/** Signed twice, and the range of the second one starts at another byte. */
const lastBroken = swapped(
  () => signedInStream(signedPdf(), 20),
  "/ByteRange [0 ",
  "/ByteRange [1 ",
);
const signers = (count: number): Make => {
  return () => {
    let file = signedPdf();
    for (let i = 1; i < count; i += 1) file = signedAgain(file, 20 + i);
    return file;
  };
};
/** A hundred signatures take a second, so they are made once. */
const once = (make: Make): Make => {
  let file: Uint8Array | undefined;
  return () => (file ??= make());
};
const full = once(signers(MAX_SIGNATURES));
const over = once(() => signedAgain(full(), 20 + MAX_SIGNATURES));
const stamped = () => signedPdf({ stampedBy: "A Service" });
/** The last digest a timestamp names is one that no browser has. */
const oddStamp = swapped(
  stamped,
  "0609608648016503040201",
  "0609608648016503040204",
);
const ALLOWS = (level: number): Make => {
  return () =>
    new Uint8Array([
      ...signedPdf(
        {},
        {
          keys: `/Reference [<< /TransformMethod /DocMDP /TransformParams << /P ${level} >> >>]`,
        },
      ),
      10,
    ]);
};

const OUTCOMES: Record<Outcome, Row> = {
  intact: row(copy.OUTCOME_LABEL.intact, good, more),
  added: row(copy.OUTCOME_LABEL.added, more, good),
  changed: row(copy.OUTCOME_LABEL.changed, "altered-text", good),
  unchecked: row(copy.OUTCOME_LABEL.unchecked, "sha1-detached", good),
};

const says = copy.reasonText;
const REASONS: Record<Reason["code"], Row> = {
  "covers-file": row(says({ code: "covers-file" }), good, more),
  added: row(says({ code: "added" }), more, good),
  content: row(says({ code: "content" }), "altered-text", "altered-signature"),
  signature: row(
    says({ code: "signature" }),
    "altered-signature",
    "altered-text",
  ),
  certificate: row(
    says({ code: "certificate" }),
    "another-certificate",
    // This one is not the signer's own either, and the signature names none.
    "another-name",
  ),
  rewritten: row(
    says({ code: "rewritten" }),
    longer(good, "2 0 obj", "% saved again\n"),
    "blank-line-in-front",
  ),
  moved: row(
    says({ code: "moved" }),
    "blank-line-in-front",
    longer(good, "2 0 obj", "\n"),
  ),
  weak: row(says({ code: "weak", name: "SHA-1" }), "sha1-detached", "sha224"),
  algorithm: row(
    says({ code: "algorithm", name: "SHA-224" }),
    "sha224",
    "sha1-detached",
  ),
  // Shown in a browser without WebCrypto: held in its own test below.
  browser: row(says({ code: "browser" }), good, good),
  "no-certificate": row(
    says({ code: "no-certificate" }),
    () => signedPdf({ certificates: [] }),
    () => signedPdf(),
  ),
  "several-certificates": row(
    says({ code: "several-certificates" }),
    () =>
      signedPdf({
        certificates: [
          certificate(),
          certificate({ names: [["2.5.4.3", "Another Name"]] }),
        ],
      }),
    // Another number: it is clear which one signed.
    () =>
      signedPdf({
        certificates: [certificate(), certificate({ serial: 6 })],
      }),
  ),
  damaged: row(says({ code: "damaged" }), junk, good),
  "two-methods": row(says({ code: "two-methods" }), "two-methods", good),
  format: row(
    says({ code: "format", name: "example.unknown" }),
    "unknown-format",
    "sentence-as-format",
  ),
  range: row(says({ code: "range" }), "gap-too-wide", good),
  "cut-short": row(
    says({ code: "cut-short" }),
    () => good().slice(0, -5),
    // The end is there, and one byte of it is another.
    swapped(good, "%%EOF\n", "%%EOF "),
  ),
  repeated: row(says({ code: "repeated" }), "two-contents", "gap-too-wide"),
  "several-signers": row(
    says({ code: "several-signers" }),
    "two-signers",
    "two-signatures",
  ),
};

const box = (keys: string): Make => {
  return () => formWithBox(`<< /FT /Sig /T (A) ${keys} >>`);
};
const large = (count: number): Make => {
  return () => formWithBox(`[${"0 ".repeat(count)}]`);
};

/** The constants of `copy.ts` by name, and what its functions say beside. */
const NOTES: Record<string, Row> = {
  NAME_NOTE: row(copy.NAME_NOTE, good, junk),
  SERVICE_NAME_NOTE: row(copy.SERVICE_NAME_NOTE, "long-term", good),
  OTHER_TOOLS_NOTE: row(copy.OTHER_TOOLS_NOTE, good, NONE),
  NAME_UNPROTECTED_NOTE: row(
    copy.NAME_UNPROTECTED_NOTE,
    () => signedPdf(),
    () => signedPdf({ bound: true }),
  ),
  DETAILS_NOTE: row(copy.DETAILS_NOTE, "altered-text", more),
  CLAIM_NOTE: row(copy.CLAIM_NOTE, good, junk),
  TIMESTAMP_NOTE: row(copy.TIMESTAMP_NOTE, "cades-timestamp", good),
  TIMESTAMP_ADDED_NOTE: row(
    copy.TIMESTAMP_ADDED_NOTE,
    "cades-timestamp",
    // It has a timestamp of the whole document and none in a signature.
    "long-term",
  ),
  TIMESTAMP_DATES_NOTE: row(
    copy.TIMESTAMP_DATES_NOTE,
    "self-made-timestamp",
    "cades-timestamp",
  ),
  TIMESTAMP_USE_NOTE: row(
    copy.TIMESTAMP_USE_NOTE,
    "self-made-timestamp",
    "cades-timestamp",
  ),
  SELF_ISSUED_NOTE: row(copy.SELF_ISSUED_NOTE, "self-signed", good),
  CLAIMED_TIME_NOTE: row(copy.CLAIMED_TIME_NOTE, good, () => signedPdf()),
  OUTSIDE_DATES_NOTE: row(copy.OUTSIDE_DATES_NOTE, "outside-dates", good),
  SAVE_SIGNED_VERSION_HINT: row(copy.SAVE_SIGNED_VERSION_HINT, more, good),
  COMPARE_HINT: row(copy.COMPARE_HINT, more, good),
  EXTRA_NOTE: row(copy.EXTRA_NOTE, "after-signature", good),
  NO_BOX_NOTE: row(
    copy.NO_BOX_NOTE,
    () => signedPdf({}, { unlisted: true }),
    () => signedPdf(),
  ),
  SHARED_NOTE: row(
    copy.SHARED_NOTE,
    () => signedPdf({}, { boxes: 1 }),
    () => signedPdf(),
  ),
  LAST_SIGNATURE_NOTE: row(
    copy.LAST_SIGNATURE_NOTE,
    "second-signature-visible",
    // The last one does not check out.
    lastBroken,
  ),
  WHO_TITLE: row(copy.WHO_TITLE, good, NONE),
  WHO_STEPS: row(copy.WHO_STEPS.join(""), good, NONE),
  NOT_CHECKED_NOTE: row(copy.NOT_CHECKED_NOTE, good, NONE),
  NO_SIGNATURE_TITLE: row(copy.NO_SIGNATURE_TITLE, box(""), box(")")),
  NO_SIGNATURE_BODY: row(copy.NO_SIGNATURE_BODY, NONE, good),
  UNREAD_TITLE: row(copy.UNREAD_TITLE, box(")"), box("")),
  UNREAD_BODY: row(copy.UNREAD_BODY, box(")"), box("")),
  UNREAD_MORE: row(
    copy.UNREAD_MORE,
    () =>
      signedPdf({}, { objects: { 20: "<< /A << /ByteRange [0 1 2 3] >> >>" } }),
    () => signedPdf({}, { objects: { 20: "(/ByteRange [0 1 2 3])" } }),
  ),
  "as many as are checked": row(/^100 signatures: /, full, good),
  MORE_SIGNATURES: row(copy.MORE_SIGNATURES, over, full),
  READER_RIGHTS_NOTE: row(copy.READER_RIGHTS_NOTE, "reader-rights", NONE),
  TOO_MUCH: row(copy.TOO_MUCH, large(600_000), large(600)),

  "coverage: all": row(
    "The whole file, except the signature itself.",
    good,
    more,
  ),
  "coverage: a part": row(
    /The first [\d,]+ bytes of the [\d,]+ bytes it has now, except/,
    more,
    good,
  ),
  "coverage: says all": row(
    "It says that it covers the whole file, except the signature itself.",
    "altered-text",
    good,
  ),
  "coverage: says a part": row(
    /It says that it covers the first [\d,]+ bytes of the/,
    () => new Uint8Array([...fixture("altered-text")(), 10]),
    "altered-text",
  ),
  "coverage: not clear": row("Not clear.", "gap-too-wide", good),
  "coverage: does not fit": row(
    "Not clear. It does not fit this file.",
    longer(good, "2 0 obj", "\n"),
    "gap-too-wide",
  ),
  "the last signature": row(
    "The last signature, by “John Second”, covers everything in the file except itself.",
    "second-signature-visible",
    () => new Uint8Array([...fixture("second-signature-visible")(), 10]),
  ),
  "the last one, a timestamp": row(
    "The last one is a timestamp by “Test Time Service”. It covers everything in the file except itself.",
    "long-term",
    "second-signature-visible",
  ),
  "the one that was added after": row(
    "Signature 2 is in that part.",
    "second-signature-visible",
    more,
  ),
  "a prepared box": row(copy.preparedNote(1)!, "zero-contents", "empty-box"),
  "prepared boxes": row(
    copy.preparedNote(2)!,
    () =>
      formWithBox(
        "<< /T (A) /Kids [<< /FT /Sig /T (B) /V << >> >> << /FT /Sig /T (C) /V << >> >>] >>",
      ),
    "zero-contents",
  ),
  "one empty box": row(copy.emptyFieldsNote(1)!, box(""), box("/V 9 0 R")),
  "empty boxes": row(
    copy.emptyFieldsNote(2)!,
    () =>
      formWithBox(
        "<< /T (A) /Kids [<< /FT /Sig /T (B) >> << /FT /Sig /T (C) >>] >>",
      ),
    box(""),
  ),
  "a timestamp that fits": row(
    /\d\d:\d\d UTC by “A Service”, the name in the service's certificate\./,
    stamped,
    () => signedPdf(),
  ),
  "a timestamp of something else": row(
    copy.timestampText({
      at: 0,
      service: null,
      state: "mismatch",
      outsideDates: false,
      otherUse: false,
    }),
    "timestamp-of-another",
    "cades-timestamp",
  ),
  "a timestamp that could not be checked": row(
    /holds a timestamp of .* by “A Service”, but it could not be checked\./,
    oddStamp,
    stamped,
  ),
  "no name": row("No name in the certificate", "blank-name", good),
  "no certificate": row("No name can be given", junk, good),
  "a format without a name": row(
    says({ code: "format", name: "" }),
    swapped(
      () => signedPdf(),
      "/SubFilter /adbe.pkcs7.detached",
      "/SubFiltex /adbe.pkcs7.detached",
    ),
    "unknown-format",
  ),
  "a format with an odd name": row(
    /It is in a format this tool does not read\.(?! The file)/,
    "sentence-as-format",
    "unknown-format",
  ),
  "nothing allowed": row(
    says({ code: "added", allowed: "nothing" }),
    ALLOWS(1),
    ALLOWS(2),
  ),
  "filling in allowed": row(
    says({ code: "added", allowed: "fill" }),
    ALLOWS(2),
    ALLOWS(3),
  ),
  "comments allowed": row(
    says({ code: "added", allowed: "comment" }),
    ALLOWS(3),
    ALLOWS(1),
  ),
  "the first ones": row(/^The first 100 signatures: /, over, full),
  "another one": row(
    ". There may be another that could not be read",
    () =>
      signedPdf({}, { objects: { 20: "<< /A << /ByteRange [0 1 2 3] >> >>" } }),
    () => signedPdf(),
  ),
};

/** They stand at the password field, or where no check was made. */
const ELSEWHERE = [
  "OUTCOME_LABEL",
  "PASSWORD_LABEL",
  "PASSWORD_HINT",
  "PASSWORD_UNSUPPORTED",
  "WRONG_PASSWORD",
  "CHECK_FAILED",
];

const draw = (bytes: Uint8Array, result: SignatureCheckResult | "failed") =>
  renderToStaticMarkup(
    withAppRouter(
      <SignatureReport
        file={new File([bytes as BlobPart], "a.pdf")}
        result={result}
        onReset={() => {}}
      />,
    ),
  )
    .replace(/<[^>]*>/g, "")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
const drawn = new Map<Uint8Array, string>();
const page = async (make: Make) => {
  const bytes = make();
  const text = drawn.get(bytes) ?? draw(bytes, await checkSignatures(bytes));
  drawn.set(bytes, text);
  return text;
};
const has = (text: string, part: string | RegExp) =>
  typeof part === "string" ? text.includes(part) : part.test(text);

afterEach(() => vi.unstubAllGlobals());

describe("every sentence of the report", () => {
  it("is in the table", () => {
    const named = [...Object.keys(NOTES), ...ELSEWHERE];
    const constants = Object.entries(copy)
      .filter(([, value]) => typeof value !== "function")
      .map(([name]) => name);
    expect(constants.length).toBeGreaterThan(30);
    expect(constants.filter((name) => !named.includes(name))).toEqual([]);
  });

  const { browser, ...reasons } = REASONS;
  it.each([
    ...Object.entries(OUTCOMES),
    ...Object.entries(reasons),
    ...Object.entries(NOTES),
  ])("%s", async (_, { text, shown, not }) => {
    expect(has(await page(shown), text), "shown").toBe(true);
    expect(has(await page(not), text), "not").toBe(false);
  });

  it("browser: where it has no way to check", async () => {
    expect(has(await page(browser.not), browser.text)).toBe(false);
    vi.stubGlobal("crypto", {});
    const text = await page(browser.shown);
    expect(has(text, browser.text)).toBe(true);
    expect(has(text, copy.OUTCOME_LABEL.intact)).toBe(false);
  });

  it("a file that the check could not go through", async () => {
    expect(draw(NONE(), "failed")).toContain(copy.CHECK_FAILED);
    expect(await page(NONE)).not.toContain(copy.CHECK_FAILED);
  });
});
