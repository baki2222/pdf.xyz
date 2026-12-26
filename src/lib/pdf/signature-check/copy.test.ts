// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { guides } from "@/lib/guides/catalog";
import {
  pageDescription,
  pageFaq,
  pageIntro,
  pageSteps,
  pageUseCases,
  stepText,
} from "@/lib/tools/page-copy";
import { tools } from "@/lib/tools/catalog";
import * as copy from "./copy";
import type { Reason, SignatureReport } from "./check";
import {
  coverageText,
  emptyFieldsNote,
  lastSignatureText,
  reasonText,
  signerName,
  summaryLine,
  timeText,
  timestampNote,
  timestampText,
} from "./copy";

/**
 * The tool knows whether a file changed. It does not know who signed it, or
 * whether a certificate is trusted, cancelled or made up. So nothing it says
 * may vouch for a person or a signature, on the page, in the report or in
 * the guide.
 *
 * Both directions (CLAUDE.md, rule 1): each pattern catches a sentence a
 * signature tool would like to say, and each such sentence is caught.
 */
const VOUCHES: readonly RegExp[] = [
  /\bvalid(ly|ity)?\b/i,
  /\b(genuine|authentic|legitimate|legally binding)\b/i,
  /\b(is|was|really|truly) signed by\b/i,
  /\b(proves?|confirms?|guarantees?|shows?) who signed\b/i,
  /\b(signer|person|identity|name) (is|was|has been) (verified|confirmed|real|trusted)\b/i,
  /\b(safe|secure) to (sign|trust|rely|pay)\b/i,
  // Shipped once: the saved version is bytes, and what a page shows from them
  // is not looked at.
  /\bsee what (that|the \w+) person signed\b/i,
  // Shipped once: the time and the reason are whatever a program wrote, and a
  // signing service's program is not the signer's.
  /\bsigner's own computer\b/i,
  /\btyped by the signer\b|\bthe signer typed\b/i,
  // Shipped once: the page's own files are asked for all the same.
  /\b(page|tool) sends nothing\b(?! about)/i,
  /\bPDF\/A\b/,
  // Shipped once: files were made whose pages showed something else.
  /\b(what you see|the pages show|the file) is (exactly )?what was signed\b/i,
  /\bpages show what was signed\b/i,
  // Shipped once: a question about a certificate names no document.
  // Shipped once: the name in a certificate can be replaced after signing.
  /\bwhole file, and nothing in it has changed\b/i,
  // Shipped once: another signature may have been added since.
  /\bnobody (has )?touched (it|the file)\b/i,
  // Shipped once, and ten files made it false: what was added is not known.
  /\bfound nothing (added later )?that shows on a page\b/i,
  /^Only (another signature|blank space|certificates)\b/,
  /\b(harmless|nothing on (a|the) page changed)\b/i,
  /\bthe (stamp|addition) (hides|changes) nothing\b/i,
  /\b(which|this) document( you have)?,? (so|and) this\b|\bwhich document you have\b/i,
  // Shipped until 2026-12-26: a signature does not cover its own value, which
  // can be written in another way, so no file is as a whole what it was.
  /\bunchanged since\b/i,
  /\bsigned version is (intact|unchanged)\b|\bintact signed version\b/i,
  /\bcovers (the whole file|everything in the file)\.(?!\S)/i,
  /\b(file|document|PDF) (is|was) (unchanged|not changed|exactly as)\b/i,
];
const TEMPTING = [
  "Signature is valid.",
  "The document has a genuine signature.",
  "This PDF was signed by Rahima Akter.",
  "The report proves who signed the PDF.",
  "The signer is verified.",
  "This contract is safe to rely on.",
  "It also checks PDF/A.",
  "The signature covers the whole file, and the file is exactly what was signed.",
  "It means that what you see is what was signed.",
  "It means that the pages show what was signed.",
  "The signature covers the whole file, and nothing in it has changed.",
  "An unchanged document only tells you that nobody touched it after it was signed.",
  "Asking the issuer would tell it that you have this document, so this page sends nothing.",
  "That means asking the company that issued it, and the question would tell them which document you have.",
];
const READ_INTO = [
  "The first signer's version can be saved, so you can see what that person signed.",
  "Save its signed version to see what the first person signed.",
  "Set by the signer's own computer.",
  "Reason typed by the signer",
  "It also shows the reason and place the signer typed.",
  "The question would tell it that somebody is checking. This tool sends nothing.",
];
const ADDITION_JUDGED = [
  "What was signed has not changed. In what was saved into the file later, this tool found nothing that shows on a page.",
  "It means that the signed part is as it was, and that this tool found nothing added later that shows on a page.",
  "Only another signature, with a place on a page to draw on.",
  "It can be harmless, such as a filled-in form field or a comment.",
  "Look at the page and check that the stamp hides nothing.",
];
const WHOLE_FILE = [
  "Unchanged since it was signed",
  "The signed version is intact, but the file was added to later",
  "2 signatures: 1 with an intact signed version, but added to later",
  "The last signature, by “John Second”, covers the whole file.",
  "The document is unchanged.",
];
TEMPTING.push(...READ_INTO, ...ADDITION_JUDGED, ...WHOLE_FILE);
const caught = (text: string) => VOUCHES.filter((p) => p.test(text));

const REASONS: Record<Reason["code"], Reason> = {
  "covers-file": { code: "covers-file" },
  content: { code: "content" },
  signature: { code: "signature" },
  certificate: { code: "certificate" },
  added: { code: "added" },
  "two-methods": { code: "two-methods" },
  weak: { code: "weak", name: "SHA-1" },
  algorithm: { code: "algorithm", name: "SHA-224" },
  browser: { code: "browser" },
  "no-certificate": { code: "no-certificate" },
  "several-certificates": { code: "several-certificates" },
  damaged: { code: "damaged" },
  format: { code: "format", name: "example.unknown" },
  range: { code: "range" },
  repeated: { code: "repeated" },
  rewritten: { code: "rewritten" },
  moved: { code: "moved" },
  "cut-short": { code: "cut-short" },
  "several-signers": { code: "several-signers" },
};

const report = (over: Partial<SignatureReport>): SignatureReport => ({
  id: "1",
  field: null,
  kind: "signature",
  outcome: "intact",
  reason: { code: "covers-file" },
  signer: null,
  claimedAt: null,
  claimedZone: true,
  outsideDates: false,
  timestamp: null,
  why: null,
  place: null,
  covered: 900,
  from: 100,
  boxes: 1,
  extra: false,
  ...over,
});

const TIMESTAMP = {
  at: 0,
  service: "A Service",
  state: "match" as const,
  outsideDates: false,
  otherUse: false,
};

/** Every string constant of the copy module, whatever its shape. */
const constants = Object.values(copy).flatMap((v): string[] =>
  typeof v === "string"
    ? [v]
    : typeof v === "function"
      ? []
      : (Object.values(v) as string[]),
);
const spoken = [
  ...constants,
  ...Object.values(REASONS).map((r) => reasonText(r)),
  ...(["match", "mismatch", "unknown"] as const).map((state) =>
    timestampText({ ...TIMESTAMP, state }),
  ),
  ...(["signature", "timestamp"] as const).map((kind) =>
    timestampNote({ ...TIMESTAMP, outsideDates: true, otherUse: true }, kind),
  ),
  lastSignatureText({
    emptyFields: 0,
    prepared: 0,
    readerRights: false,
    unread: false,
    more: false,
    signatures: [report({}), report({})],
  })!,
  reasonText({ code: "added", allowed: "nothing" }),
  reasonText({ code: "added", allowed: "fill" }),
  reasonText({ code: "added", allowed: "comment" }),
];

const SLUG = "verify-pdf-signatures";
const tool = tools.find((t) => t.slug === SLUG)!;
const guide = guides.find((g) => g.tools[0] === SLUG)!;
const page = [
  pageDescription(tool),
  tool.tagline,
  tool.cardSummary ?? "",
  ...pageIntro(tool),
  ...pageUseCases(tool).flatMap((u) => [u.title, u.body]),
  ...pageSteps(tool).map(stepText),
  ...pageFaq(tool).flatMap((f) => Object.values(f).map(String)),
];
const guideText = [
  guide.title,
  guide.description,
  ...guide.intro,
  ...guide.steps,
  ...guide.sections.flatMap((s) => [s.heading, ...s.body]),
  ...guide.faq.flatMap((f) => [f.question, f.answer]),
];

describe("nothing vouches for the signer", () => {
  it("the patterns and the tempting sentences catch each other", () => {
    for (const s of TEMPTING) expect(caught(s), s).not.toEqual([]);
    for (const p of VOUCHES)
      expect(
        TEMPTING.some((s) => p.test(s)),
        String(p),
      ).toBe(true);
  });

  it("reads the report, the tool page and the guide", () => {
    expect(spoken.length).toBeGreaterThan(35);
    expect(page.length).toBeGreaterThan(20);
    expect(guideText.length).toBeGreaterThan(20);
  });

  it.each([
    ["the report", spoken],
    ["the tool page", page],
    ["the guide", guideText],
  ])("%s", (_, texts) => {
    // A question may ask it; the answer under it is read like the rest.
    const said = texts.filter((t) => !t.endsWith("?"));
    expect(said.filter((t) => caught(t).length > 0)).toEqual([]);
  });

  it("the page and the guide say what the name is worth", () => {
    for (const texts of [page, guideText, spoken])
      expect(texts.join(" ")).toMatch(
        /anyone can make (a certificate|one) with any name/i,
      );
  });

  it("the card draws no tick and no green", () => {
    const source = readFileSync(
      join(process.cwd(), "src/components/tools/runner/signature-report.tsx"),
      "utf8",
    );
    expect(source).toMatch(/lucide-react/);
    expect(source).not.toMatch(
      /Check(Circle|Check)?\b.*lucide|CheckCircle2|BadgeCheck|ShieldCheck|FileCheck/,
    );
    expect(source).not.toMatch(/\b(text|bg|border)-ok\b/);
  });
});

describe("what the sentences say", () => {
  it("every reason has its own sentence", () => {
    const all = Object.values(REASONS).map((r) => reasonText(r));
    expect(new Set(all).size).toBe(all.length);
  });

  it("counts each outcome, the ones to look at first", () => {
    const s = (outcome: SignatureReport["outcome"]) => report({ outcome });
    const line = (signatures: SignatureReport[], more = false) =>
      summaryLine({
        emptyFields: 0,
        prepared: 0,
        readerRights: false,
        unread: false,
        more,
        signatures,
      });
    expect(line([s("intact")])).toBe(
      "1 signature: what was signed is unchanged, and nothing was added after it",
    );
    expect(line([s("intact"), s("changed"), s("intact")])).toBe(
      "3 signatures: 1 changed, or the signature does not match",
    );
    expect(line([s("added")])).toBe(
      "1 signature: what was signed is unchanged, but more stands after it in the file",
    );
    expect(line([s("added"), s("intact")])).toBe(
      "2 signatures: what was signed is unchanged for each one, and nothing was added after the last one",
    );
    // It said "1 where what was signed is unchanged, but more stands after it"
    // first, for a contract that two people signed and nobody touched.
    expect(line([s("added"), s("added")])).toBe(
      "2 signatures: what was signed is unchanged for each one, but more stands after the last one in the file",
    );
    // Which one is the last is not known when there are more.
    expect(line([s("added"), s("added")], true)).toBe(
      "The first 2 signatures: what was signed is unchanged for each one",
    );
    expect(line([s("changed"), s("unchecked"), s("intact")])).toBe(
      "3 signatures: 1 changed, or the signature does not match; 1 could not be checked",
    );
    expect(line([s("unchecked"), s("unchecked")], true)).toBe(
      "The first 2 signatures: 2 could not be checked",
    );
  });

  it("does not call a timestamp a signature", () => {
    const s = (
      kind: SignatureReport["kind"],
      outcome: SignatureReport["outcome"],
    ) => report({ kind, outcome });
    const line = (...signatures: SignatureReport[]) =>
      summaryLine({
        emptyFields: 0,
        prepared: 0,
        readerRights: false,
        unread: false,
        more: false,
        signatures,
      });
    expect(line(s("signature", "added"), s("timestamp", "intact"))).toBe(
      "1 signature and 1 timestamp: what was signed is unchanged for each one, and nothing was added after the last one",
    );
    expect(
      line(
        s("signature", "added"),
        s("timestamp", "added"),
        s("timestamp", "changed"),
      ),
    ).toBe(
      "1 signature and 2 timestamps: 1 changed, or the timestamp does not match",
    );
    expect(line(s("timestamp", "changed"))).toBe(
      "1 timestamp: changed, or the timestamp does not match",
    );
    // Every sentence on its card.
    for (const reason of Object.values(REASONS)) {
      const text = copy.forKind(reasonText(reason), "timestamp");
      expect(text, text).not.toMatch(/\b(the|this|a|no) signature\b(?! box)/i);
    }
    expect(copy.forKind(copy.NO_BOX_NOTE, "timestamp")).toMatch(
      /no signature box .* shows this timestamp/,
    );
    expect(copy.forKind(copy.NAME_NOTE, "signature")).toBe(copy.NAME_NOTE);
  });

  it("names the one that was added after, when it holds and stands there", () => {
    const first = report({
      outcome: "added",
      reason: REASONS.added,
      covered: 500,
    });
    const text = (later: Partial<SignatureReport>) =>
      copy.cardText(first, {
        emptyFields: 0,
        prepared: 0,
        readerRights: false,
        unread: false,
        more: false,
        signatures: [first, report({ id: "2", from: 600, ...later })],
      });
    expect(text({})).toContain("Signature 2 is in that part.");
    expect(text({ kind: "timestamp" })).toContain(
      "Timestamp 2 is in that part.",
    );
    for (const later of [
      { outcome: "changed", reason: REASONS.content },
      { outcome: "unchecked", reason: REASONS.range, covered: null },
      { from: 499 },
      { from: null },
    ] as const)
      expect(text(later)).not.toContain("is in that part");
  });

  it("says how much of the file a signature covers", () => {
    const added = report({
      outcome: "added",
      reason: REASONS.added,
      covered: 12345,
    });
    expect(coverageText(report({}), 1000)).toBe(
      "The whole file, except the signature itself.",
    );
    // It said "The file as it was then" once. The value in it can be written
    // in another way, so it is that file but for the signature.
    expect(coverageText(added, 20000)).toBe(
      "The first 12,345 bytes of the 20,000 bytes it has now, except the signature itself.",
    );
    // Only a file that checks out is known to be as it was: "The file as it
    // was then" once stood on a card that said "Changed".
    for (const [outcome, reason] of [
      ["changed", REASONS.content],
      ["unchecked", REASONS.weak],
    ] as const) {
      const text = (covered: number) =>
        coverageText(report({ outcome, reason, covered }), 20000);
      expect(text(20000)).toBe(
        "It says that it covers the whole file, except the signature itself.",
      );
      expect(text(12345)).toBe(
        "It says that it covers the first 12,345 bytes of the 20,000 bytes in this file, except the signature itself.",
      );
    }
    expect(coverageText(report({ covered: null }), 1000)).toBe("Not clear.");
    expect(
      coverageText(
        report({ covered: null, reason: { code: "rewritten" } }),
        1000,
      ),
    ).toBe("Not clear. It does not fit this file.");
  });

  it("an added-to file: may differ, is usual, and says nothing of what it is", () => {
    const text = reasonText({ code: "added" });
    expect(text).toMatch(/pages you see now may differ from what was signed/);
    expect(text).toMatch(/usual when another person signs afterwards/);
    expect(text).toMatch(/does not check what was added/);
    // One signer with long-term data: nobody else signed.
    expect(text).toMatch(/signing programs add certificates or a timestamp/);
    expect(reasonText({ code: "added", allowed: "fill" })).toMatch(
      /form fields can be filled in/,
    );
    expect(reasonText({ code: "added", allowed: "nothing" })).toMatch(
      /signer set this PDF so that nothing may be changed after signing/,
    );
  });

  it("says that there may be more, and never none, when something did not read", () => {
    const title = (signatures: SignatureReport[], unread: boolean) =>
      copy.reportTitle({
        emptyFields: 0,
        prepared: 0,
        readerRights: false,
        more: false,
        unread,
        signatures,
      });
    expect(title([], false)).toBe(copy.NO_SIGNATURE_TITLE);
    expect(title([], true)).toBe(copy.UNREAD_TITLE);
    expect(title([report({})], true)).toBe(
      "1 signature found: what was signed is unchanged, and nothing was added after it. There may be another that could not be read",
    );
    // Which one is the last is not known then.
    expect(
      lastSignatureText({
        emptyFields: 0,
        prepared: 0,
        readerRights: false,
        more: false,
        unread: true,
        signatures: [report({}), report({})],
      }),
    ).toBeNull();
  });

  it("names the last signature only when it covers all but itself", () => {
    const signer = {
      name: "John Second",
      organisation: null,
      email: null,
      issuer: null,
      notBefore: null,
      notAfter: null,
      selfIssued: false,
      bound: false,
    };
    const text = (signatures: SignatureReport[], more = false) =>
      lastSignatureText({
        emptyFields: 0,
        prepared: 0,
        readerRights: false,
        unread: false,
        more,
        signatures,
      });
    const added = report({ outcome: "added", reason: REASONS.added });
    const last = report({ signer });
    expect(text([added, last])).toBe(
      `The last signature, by “John Second”, covers everything in the file except itself. ${copy.LAST_SIGNATURE_NOTE}`,
    );
    // No name, and nothing to say of one.
    expect(text([added, report({})])).toBe(
      "The last signature covers everything in the file except itself.",
    );
    expect(text([added, { ...last, kind: "timestamp" }])).toBe(
      `The last one is a timestamp by “John Second”. It covers everything in the file except itself. ${copy.LAST_SIGNATURE_NOTE}`,
    );
    expect(text([last, added])).toBeNull();
    expect(text([last])).toBeNull();
    expect(text([added, last], true)).toBeNull();
    expect(text([added, report({ outcome: "unchecked" })])).toBeNull();
  });

  it("no name can end our quotation and go on in our words", () => {
    const signer = (name: string) => ({
      name,
      organisation: null,
      email: null,
      issuer: null,
      notBefore: null,
      notAfter: null,
      selfIssued: false,
      bound: false,
    });
    const last = (name: string) =>
      lastSignatureText({
        emptyFields: 0,
        prepared: 0,
        readerRights: false,
        unread: false,
        more: false,
        signatures: [report({}), report({ signer: signer(name) })],
      })!;
    const stamp = (service: string) => timestampText({ ...TIMESTAMP, service });
    // Every mark that is drawn like the end of a quotation, by code point.
    const marks = [
      0x22, 0x201c, 0x201d, 0x201e, 0x201f, 0xab, 0xbb, 0x2039, 0x203a, 0xff02,
      0x300d, 0x300f, 0x301e, 0x2ba, 0x2dd, 0x2ee, 0x5f4, 0x2033, 0x2036,
      0x275e, 0x1f677,
    ].map((c) => String.fromCodePoint(c));
    for (const mark of [...marks, "''", "\u2019\u2019", ",,", "\u2019 '"]) {
      const name = `John${mark}, was checked and is really this person. By ${mark}John`;
      for (const text of [last(name), stamp(name)]) {
        const inner = text.slice(text.indexOf("“") + 1, text.indexOf("”"));
        expect(text.match(/[“”]/g), text).toHaveLength(2);
        expect(inner, text).toMatch(/was checked and is really.*John$/);
        expect(inner.includes(mark), `${mark} in ${inner}`).toBe(false);
      }
    }
    // What names are written with stays.
    for (const name of [
      "Seán O\u2019Brien-Smith (R&D), Ltd.",
      "রহিমা আক্তার",
      "a.person@example.com",
    ])
      expect(last(name)).toContain(`“${name}”`);
    expect(last("\u201d")).toBe(
      "The last signature covers everything in the file except itself.",
    );
  });

  it("says what is not protected, not only the name", () => {
    for (const word of ["name", "email", "issuer", "dates"])
      expect(copy.NAME_UNPROTECTED_NOTE).toContain(word);
  });

  it("whoever sends people to Compare PDF names the button that shows the pages", () => {
    // Its first answer is "No changes" for a price drawn as a comment.
    const button = readFileSync(
      join(
        process.cwd(),
        "src/components/tools/runner/compare/compare-result.tsx",
      ),
      "utf8",
    );
    const label =
      /showOverlayAt\(0\)[^<]*>\s*([A-Z][a-z]+ [a-z]+)\s*<\/button>/.exec(
        button,
      )?.[1];
    expect(label).toBe("Overlay pages");
    const answer = pageFaq(tool).map((f) =>
      Object.values(f).map(String).join(" "),
    );
    for (const text of [
      copy.COMPARE_HINT,
      pageSteps(tool).map(stepText).join(" "),
      answer.find((a) => /say that more stands after what was signed/.test(a))!,
      guide.steps.find((s) => s.includes("Compare"))!,
    ])
      expect(text).toContain(label);
  });

  it("numbers the saved file when there are several signatures", () => {
    expect(copy.signedVersionName("contract", "1", 1)).toBe(
      "contract-signed-version.pdf",
    );
    expect(copy.signedVersionName("contract", "2", 3)).toBe(
      "contract-signed-version-2.pdf",
    );
  });

  it("puts a format's name in quotes, and only when it is a name", () => {
    const text = (name: string) => reasonText({ code: "format", name });
    expect(text("example.unknown")).toContain("“example.unknown”");
    expect(text("XYZ. What was signed is unchanged")).toBe(
      "It is in a format this tool does not read.",
    );
  });

  it("says what a timestamp is worth, and what is odd about it", () => {
    expect(timestampNote(TIMESTAMP, "timestamp")).toBe(copy.TIMESTAMP_NOTE);
    expect(timestampNote(TIMESTAMP, "signature")).toBe(
      `${copy.TIMESTAMP_ADDED_NOTE} ${copy.TIMESTAMP_NOTE}`,
    );
    const odd = timestampNote(
      { ...TIMESTAMP, outsideDates: true, otherUse: true },
      "signature",
    );
    expect(odd).toContain(copy.TIMESTAMP_DATES_NOTE);
    expect(odd).toContain(copy.TIMESTAMP_USE_NOTE);
  });

  it("gives times in UTC, and says when the file names no zone", () => {
    const at = Date.UTC(2026, 11, 23, 4, 15);
    expect(timeText(at)).toBe("23 December 2026, 04:15 UTC");
    expect(timeText(at, false)).toBe(
      "23 December 2026, 04:15, no time zone given",
    );
  });

  it("falls back to the organisation, then to saying there is no name", () => {
    const signer = {
      name: null,
      organisation: "Example Company",
      email: null,
      issuer: null,
      notBefore: null,
      notAfter: null,
      selfIssued: false,
      bound: false,
    };
    expect(signerName(signer)).toBe("Example Company");
    expect(signerName({ ...signer, organisation: null })).toBe(
      "No name in the certificate",
    );
    expect(signerName(null)).toBe("No name can be given");
  });

  it("counts empty boxes", () => {
    expect(emptyFieldsNote(0)).toBeNull();
    expect(emptyFieldsNote(2)).toContain("2 signature boxes");
    expect(copy.preparedNote(0)).toBeNull();
    expect(copy.preparedNote(1)).toMatch(/^One box .* no signature in the box/);
    expect(copy.preparedNote(2)).toMatch(/^2 boxes .* no signature in them/);
  });
});
