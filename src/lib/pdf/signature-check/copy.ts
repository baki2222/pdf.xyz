import type {
  Allowed,
  Outcome,
  Reason,
  SignatureCheck,
  SignatureReport,
  SignerDetails,
} from "./check";

/**
 * Every sentence Verify PDF Signatures says about a file.
 *
 * Four rules, held by `copy.test.ts`. No sentence calls a signature or a
 * person valid, trusted, genuine or real: the tool knows whether the file
 * changed and nothing about who signed it. No sentence says of the whole file
 * that it is unchanged: no signature covers its own place in it. No sentence,
 * under any outcome, promises that what a page shows is what was signed. And
 * no sentence says what a later addition is, or that it does no harm: the tool
 * does not know. `signature-sentences.test.tsx` has a file for each of them,
 * and one that is nearly the same and does not get it.
 */

export const OUTCOME_LABEL: Record<Outcome, string> = {
  intact: "What was signed is unchanged, and nothing was added after it",
  added: "What was signed is unchanged, but more stands after it in the file",
  changed: "Changed, or the signature does not match",
  unchecked: "Could not be checked",
};

/** A sentence about a signature, said of a timestamp when it is one. */
export const forKind = (text: string, kind: SignatureReport["kind"]) =>
  kind === "timestamp"
    ? text.replace(
        /\b(the|this|this same|such a|no) signature\b(?! box)/gi,
        (_, the: string) => `${the} timestamp`,
      )
    : text;

/** Under the name of a time service. */
export const SERVICE_NAME_NOTE =
  "This is the name written in the certificate. Anyone can make a certificate with any name, and this tool does not know if it is really this service.";
export const NAME_NOTE =
  "This is the name written in the certificate. Anyone can make a certificate with any name, and this tool does not know if it is really this person.";

/** Under a name from a certificate the signature does not tie itself to. */
export const NAME_UNPROTECTED_NOTE =
  "This signature does not protect the certificate, so the name, email, issuer and dates from it could have been replaced after signing.";

/** Over the rows of a signature that did not check out. */
export const DETAILS_NOTE =
  "The details below are what the file says now. No signature that checks out stands behind them.";

export const CLAIM_NOTE = "The certificate says this. It is not checked here.";

export const TIMESTAMP_NOTE =
  "Anyone can make a time service with any name, and this tool does not know if this one is real. So the time is not proof.";

export const TIMESTAMP_ADDED_NOTE =
  "It was added after signing, so the signature does not cover it.";

export const TIMESTAMP_DATES_NOTE =
  "The time is outside the dates of the service's certificate.";

export const TIMESTAMP_USE_NOTE =
  "That certificate does not say that it is for timestamps.";

export const SELF_ISSUED_NOTE =
  "The certificate names itself as its issuer, so nobody else stands behind the name.";

export const CLAIMED_TIME_NOTE =
  "Set by the computer that made the signature. It can be wrong.";

export const OUTSIDE_DATES_NOTE =
  "That is outside the dates of the certificate.";

export const SAVE_SIGNED_VERSION_HINT =
  "This saves the file up to the end of what this signature covers, without what stands after it. Open it, or compare it with the file you got, using";
/** Its first answer is about words: a new price drawn as a comment is none. */
export const COMPARE_HINT =
  "Press “Overlay pages” there and look at the pages. The first result compares only the text of the pages, so it can say “No changes” when a comment, a stamp or a filled-in field was added.";

/** Under an outcome that holds, when the signature's value goes on behind it. */
export const EXTRA_NOTE =
  "The place in the file that holds this signature also holds something else, which the signature does not cover.";
export const NO_BOX_NOTE =
  "This tool found no signature box in the document that shows this signature. The box may have been removed, or there may never have been one.";
export const SHARED_NOTE =
  "More than one signature box in the document shows this same signature.";

/** What the page says beside the reason. */
export const cardNotes = (s: SignatureReport): string[] => [
  ...(s.extra ? [forKind(EXTRA_NOTE, s.kind)] : []),
  ...(s.boxes === 0 ? [forKind(NO_BOX_NOTE, s.kind)] : []),
  ...(s.boxes !== null && s.boxes > 1 ? [forKind(SHARED_NOTE, s.kind)] : []),
];

/** The saved file's name, with the signature's number when there are several. */
export function signedVersionName(stem: string, id: string, of: number) {
  return `${stem}-signed-version${of > 1 ? `-${id}` : ""}.pdf`;
}

export const LAST_SIGNATURE_NOTE =
  "This is the name in its certificate. Anyone can make a certificate with any name.";
/**
 * A name from the file inside a sentence of ours: letters, numbers and the
 * few signs names are written with. No kind of quotation mark is one of them,
 * so a name cannot end the quotation and say the rest of the sentence.
 */
function quoted(name: string | null | undefined): string | null {
  const text = name
    ?.replace(
      /[\u02b0-\u02ff]|[^\p{L}\p{M}\p{N}\u200c\u200d .,&()/@_:+'\u2019-]/gu,
      "",
    )
    // Two of these side by side look like one mark that ends a quotation.
    .replace(/(['\u2019,])[ '\u2019,]*(?=['\u2019,])/g, "")
    .trim();
  return text ? `“${text}”` : null;
}

/** The last signature, when it reads "intact"; it stands under the title. */
export function lastSignatureText(check: SignatureCheck): string | null {
  const last = check.signatures.at(-1);
  if (check.signatures.length < 2 || check.more || check.unread) return null;
  if (last?.outcome !== "intact") return null;
  const name = quoted(last.signer?.name ?? last.signer?.organisation);
  const note = name ? ` ${LAST_SIGNATURE_NOTE}` : "";
  return last.kind === "timestamp"
    ? `The last one is a timestamp${name ? ` by ${name}` : ""}. It covers everything in the file except itself.${note}`
    : `The last signature${name ? `, by ${name},` : ""} covers everything in the file except itself.${note}`;
}

export const WHO_TITLE = "To find out who really signed";

export const WHO_STEPS = [
  "Ask the signer, on a phone number or address you already have. Do not use one from the PDF or from the message it came in.",
  "Open the PDF in Adobe Acrobat Reader. It compares the issuer with its own list of trusted issuers.",
] as const;

export const NOT_CHECKED_NOTE =
  "Not checked here: whether the issuer is one to trust, and whether the certificate was cancelled. Asking the issuer would tell it that somebody is checking this signer's certificate, so this tool does not ask, and sends nothing about the file or the signature.";

export const NO_SIGNATURE_TITLE = "This PDF has no digital signature";

/** In its place when something in the file could be one and did not read. */
export const UNREAD_TITLE =
  "This PDF may hold a signature that this tool could not read";
export const UNREAD_BODY =
  "Something in the file is stored like a signature or a signature box, and it does not read. So this tool cannot say that there is no signature. It can also be one in a PDF that is attached to this one: save that PDF and check it by itself. Open the PDF in Adobe Acrobat Reader to see what it finds.";
/** Under the signatures that are listed. */
export const UNREAD_MORE =
  "The file may hold another signature that this tool could not read. It can also be one in a PDF that is attached to this one: save that PDF and check it by itself. Open the PDF in Adobe Acrobat Reader to see if it lists more signatures than this page.";

export const NO_SIGNATURE_BODY =
  "A picture of a signature, or a name typed on the page, is part of the page. It has no certificate and cannot be checked.";

export const MORE_SIGNATURES =
  "This file has more signatures than this tool checks. Only the first ones are shown.";

export const READER_RIGHTS_NOTE =
  "Adobe software marked this form so that Adobe Reader can save it. The mark is stored like a signature, but no person signed with it.";

export const PASSWORD_LABEL = "Password for this PDF";
export const PASSWORD_HINT =
  "It is used here in your browser to read the signatures, and is never uploaded.";
export const WRONG_PASSWORD = "That password does not open this PDF.";
export const PASSWORD_UNSUPPORTED =
  "This PDF's encryption can't be opened in your browser.";
export const CHECK_FAILED =
  "This PDF could not be read well enough to look for signatures. It may be damaged.";
/** Nothing is wrong with such a file, so nothing bad is said of it. */
export const TOO_MUCH =
  "This PDF holds more than this tool can read in your browser, so its signatures were not checked. Open it in Adobe Acrobat Reader to see them.";

/** What stands over the report. */
export const reportTitle = (check: SignatureCheck): string =>
  check.signatures.length > 0
    ? summaryLine(check)
    : check.unread
      ? UNREAD_TITLE
      : NO_SIGNATURE_TITLE;

/** "1 signature and 2 timestamps". */
function countText({ signatures }: SignatureCheck): string {
  return (["signature", "timestamp"] as const)
    .flatMap((kind) => {
      const k = signatures.filter((s) => s.kind === kind).length;
      return k === 0 ? [] : [`${k} ${kind}${k === 1 ? "" : "s"}`];
    })
    .join(" and ");
}

/** The number of them, and the one thing to know: the worst, if any is bad. */
export function summaryLine(check: SignatureCheck): string {
  const { signatures: all, more } = check;
  const count = `${more ? "The first " : ""}${countText(check)}${check.unread ? " found" : ""}`;
  const label = (outcome: Outcome) => {
    const some = all.filter((s) => s.outcome === outcome);
    const text = OUTCOME_LABEL[outcome].toLowerCase();
    return some.every((s) => s.kind === "timestamp")
      ? forKind(text, "timestamp")
      : text;
  };
  const bad = (["changed", "unchecked"] as const).flatMap((outcome) => {
    const k = all.filter((s) => s.outcome === outcome).length;
    return k === 0 ? [] : [`${k} ${label(outcome)}`];
  });
  const after = more
    ? ""
    : all.at(-1)?.outcome === "intact"
      ? ", and nothing was added after the last one"
      : ", but more stands after the last one in the file";
  const answer =
    all.length === 1
      ? label(all[0]!.outcome)
      : bad.length > 0
        ? bad.join("; ")
        : `what was signed is unchanged for each one${after}`;
  return `${count}: ${answer}${check.unread ? ". There may be another that could not be read" : ""}`;
}

export function emptyFieldsNote(n: number): string | null {
  if (n === 0) return null;
  return n === 1
    ? "It has one signature box that nobody has signed."
    : `It has ${n} signature boxes that nobody has signed.`;
}

/** Boxes that hold only the room for a signature. */
export function preparedNote(n: number): string | null {
  if (n === 0) return null;
  return n === 1
    ? "One box in it was prepared for a signature, but there is no signature in the box."
    : `${n} boxes in it were prepared for a signature, but there is no signature in them.`;
}

/** The next one that holds and is written past what `s` covers. */
function next(s: SignatureReport, check: SignatureCheck): string | null {
  const later = check.signatures.find(
    (x) =>
      (x.outcome === "intact" || x.outcome === "added") &&
      s.covered !== null &&
      x.from !== null &&
      x.from >= s.covered,
  );
  return later
    ? `${later.kind === "timestamp" ? "Timestamp" : "Signature"} ${later.id} is in that part.`
    : null;
}

/** What a card says under its answer. */
export const cardText = (s: SignatureReport, check: SignatureCheck): string =>
  forKind(
    reasonText(s.reason, s.outcome === "added" ? next(s, check) : null),
    s.kind,
  );

/** Over the other tools, under a signed file. */
export const OTHER_TOOLS_NOTE =
  "Most tools save a new copy, and a signature does not hold in the copy. Keep this file as it is.";

export function reasonText(
  reason: Reason,
  later: string | null = null,
): string {
  switch (reason.code) {
    case "covers-file":
      return "This signature covers every byte of the file except the signature itself, which no signature can cover. None of the bytes it covers has changed, and nothing was added after them. This tool compares bytes. It does not look at the pages.";
    case "content":
      return "The signature was made for something else than what is in this file now. Something in the signed part is different.";
    case "signature":
      return "The signature does not match this file. The file, the signature or the certificate in it was changed or damaged, or they never belonged together.";
    case "certificate":
      return "The signature names another certificate than the one in the file, so the name in that one means nothing.";
    case "added":
      return `None of the bytes that this signature covers has changed. There is more after them in the file, and the signature does not cover that. ${later ? `${later} ` : ""}This is usual when another person signs afterwards, and some signing programs add certificates or a timestamp after signing. This tool does not check what was added. The pages you see now may differ from what was signed.${
        reason.allowed ? ` ${ALLOWED[reason.allowed]}` : ""
      }`;
    case "two-methods":
      return "The signature names two different methods, and it does not match with the one this tool tried.";
    case "rewritten":
      return "The signature does not fit this file. It is not in the place it names. That happens when a program saves the PDF as a new file, which most do when a page is edited, or when a PDF is merged or compressed. The pages may be the same or may be different, and this signature can no longer tell. Ask the signer for the file as they signed it.";
    case "moved":
      return "The signature does not fit this file. Something stands in front of the PDF, and the signature is out of its place by as much. A server can do this when it sends a blank line before the file. Ask for the file again, sent in another way.";
    case "weak":
      return `It was made with ${reason.name}. That is too weak today: a different document can be made to fit such a signature, so a match proves nothing.`;
    case "algorithm":
      return `It was made with ${reason.name}, which this tool cannot check.`;
    case "browser":
      return "This browser cannot check this kind of signature. Try a newer browser.";
    case "no-certificate":
      return "This tool found no certificate in the file that fits the signature, so there is nothing to check it against.";
    case "several-certificates":
      return "The file holds more than one certificate that fits this signature, so it is not clear which one it was made with.";
    case "damaged":
      return "The signature cannot be read. It may be damaged or cut short.";
    case "format":
      return reason.name
        ? /^[\w.-]{1,40}$/.test(reason.name)
          ? `It is in a format this tool does not read. The file calls it “${reason.name}”.`
          : "It is in a format this tool does not read."
        : "It does not name its format.";
    case "range":
      return "This tool cannot tell that the signature covers everything in the file except itself. A changed page could be in a part it leaves out.";
    case "cut-short":
      return "The signature says that it covers more than this file holds. A download that stopped early does this. Get the file again.";
    case "several-signers":
      return "It was made by more than one signer at once, which this tool does not check.";
    case "repeated":
      return "The signature gives one of its details twice, so it is not clear which one counts.";
  }
}

const ALLOWED: Record<Allowed, string> = {
  nothing:
    "But the signer set this PDF so that nothing may be changed after signing. Only certificates and timestamps for later checks may be added. This tool does not check if that is all that was added.",
  fill: "The signer set this PDF so that form fields can be filled in and other people can sign after them. This tool does not check if that is all that was done.",
  comment:
    "The signer set this PDF so that form fields can be filled in, comments can be added and other people can sign after them. This tool does not check if that is all that was done.",
};

const bytes = (n: number) => `${n.toLocaleString("en-US")} bytes`;

export function coverageText(
  report: SignatureReport,
  fileBytes: number,
): string {
  if (report.reason.code === "rewritten")
    return "Not clear. It does not fit this file.";
  if (report.covered === null) return "Not clear.";
  if (report.reason.code === "covers-file")
    return "The whole file, except the signature itself.";
  const part = `the first ${bytes(report.covered)} of the ${bytes(fileBytes)}`;
  if (report.outcome === "added")
    return `${part[0]!.toUpperCase()}${part.slice(1)} it has now, except the signature itself.`;
  // It did not check out, so nothing here is known to be as it was then.
  return report.covered === fileBytes
    ? "It says that it covers the whole file, except the signature itself."
    : `It says that it covers ${part} in this file, except the signature itself.`;
}

/** Always UTC, so two people reading one file read one time. */
export function timeText(ms: number, zone = true): string {
  const text = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  })
    .format(ms)
    .replace(" at ", ", ");
  return zone ? `${text} UTC` : `${text}, no time zone given`;
}

export function dayText(ms: number | null): string {
  return ms === null
    ? "not given"
    : new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "long",
        year: "numeric",
        timeZone: "UTC",
      }).format(ms);
}

export function signerName(signer: SignerDetails | null): string {
  if (!signer) return "No name can be given";
  const { name, organisation } = signer;
  if (!name) return organisation ?? "No name in the certificate";
  return organisation && organisation !== name
    ? `${name}, ${organisation}`
    : name;
}

/** What a time from a timestamp is worth; it stands under every one. */
export function timestampNote(
  t: NonNullable<SignatureReport["timestamp"]>,
  kind: SignatureReport["kind"],
): string {
  return [
    kind === "signature" && TIMESTAMP_ADDED_NOTE,
    TIMESTAMP_NOTE,
    t.outsideDates && TIMESTAMP_DATES_NOTE,
    t.otherUse && TIMESTAMP_USE_NOTE,
  ]
    .filter(Boolean)
    .join(" ");
}

export function timestampText(
  t: NonNullable<SignatureReport["timestamp"]>,
): string {
  if (t.state === "mismatch")
    return "The file holds a timestamp, but it was made for something else. Do not rely on it.";
  const service = quoted(t.service);
  const from = service ? ` by ${service}` : "";
  return t.state === "match"
    ? `${timeText(t.at)}${from}${service ? ", the name in the service's certificate" : ""}.`
    : `The file holds a timestamp of ${timeText(t.at)}${from}, but it could not be checked.`;
}
