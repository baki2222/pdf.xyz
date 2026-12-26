import type { ToolContent } from "./types";
import { MAX_SIGNATURES } from "@/lib/pdf/signature-check/check";
import { OUTCOME_LABEL } from "@/lib/pdf/signature-check/copy";
import { BOARD_PAGE_LIMIT_SENTENCE } from "@/lib/pdf/pdfjs-board-limit";
import { getRunnerKind } from "@/lib/pdf/registry";
import {
  type FileRunnerKind,
  RUNNER_FILE_CEILINGS,
} from "@/lib/tools/file-ceilings";

/*
 * What the tool says about each signed fixture, made with openssl, pypdf and
 * MuPDF, is held in src/lib/pdf/signature-check/check.test.ts, and through
 * the served page in e2e/verify-signatures.spec.ts. It never says that a
 * signature is valid or that a person signed: `signature-check/copy.ts`.
 */
const ceilingMb = Math.round(
  RUNNER_FILE_CEILINGS[
    getRunnerKind("verify-pdf-signatures") as FileRunnerKind
  ] /
    (1024 * 1024),
);

const content: ToolContent = {
  slug: "verify-pdf-signatures",

  seoTitle: "Verify PDF Signatures: Was the PDF Changed?",

  metaDescription:
    "Open a signed PDF and see if it was changed after signing, the name in each certificate and the signing time. Checked in your browser, no upload.",

  intro: [
    "Verify PDF Signatures reads every digital signature in a PDF and tells you, for each one, whether what was signed has changed. It also shows the name in the certificate, who issued it, its dates, the signing time and the reason and place written in the signature. A certificate is a small file with a name in it that comes with the signature. A timestamp is a time that another service added to it.",
    `There are four answers. “${OUTCOME_LABEL.intact}” means that the signature covers every byte of the file except itself, and that nothing in what it covers has changed. “${OUTCOME_LABEL.added}” means that the signed part is still there unchanged, but the file goes on after it, so the pages you see now may differ. You can then save the signed version: exactly the bytes that the signature covers, with the signature in it. “${OUTCOME_LABEL.changed}” means that the signature does not fit the file: something is different from what was signed, or the file was saved again as a new one. “${OUTCOME_LABEL.unchecked}” means that this tool cannot tell, and it says why.`,
    `It does not tell you who the signer really is. Anyone can make a certificate with any name in it, so a file with nothing changed in it can still be signed by somebody else. The report says so under the name, and under the name of a timestamp service, and says how to find out. It runs in your browser and the PDF is not uploaded. It takes one PDF of up to ${ceilingMb} MB, and checks up to ${MAX_SIGNATURES} signatures in it. ${BOARD_PAGE_LIMIT_SENTENCE}`,
  ],

  useCases: [
    {
      title: "A signed contract comes back by email",
      body: "See if what was signed is unchanged, or if the file was changed or added to later.",
    },
    {
      title: "Two people signed one PDF",
      body: "Each signature is checked by itself. The first signer's version can be saved, without what was added after it.",
    },
    {
      title: "An invoice or certificate says it is digitally signed",
      body: "Read the name in the certificate and who issued it, then ask the sender if they match.",
    },
    {
      title: "Before you edit a signed PDF",
      body: "Look at what the signature says now. Most edits, and most tools, end it.",
    },
  ],

  steps: [
    {
      title: "Open the signed PDF",
      body: `Drop the PDF on the box, or click the box to pick it, up to ${ceilingMb} MB. The check starts by itself. If the PDF needs a password to open, type it in the field that appears.`,
    },
    {
      title: "Read the answer for each signature",
      body: `Each signature has its own card, with the answer first and the reason under it. If there is more in the file after the signed part, press “Save the signed version” to get the PDF without it, and compare it with the one you have. In Compare PDF, press Overlay pages to see added stamps, comments and filled-in fields: the text result does not show them.`,
    },
    {
      title: "Check the name another way",
      body: "Ask the signer on a phone number or address you already have, or open the PDF in Adobe Acrobat Reader, which compares the issuer with its own list.",
    },
  ],

  faqs: [
    {
      q: "Does this prove who signed the PDF?",
      a: "No. It shows the name written in the certificate, and anyone can make a certificate with any name. If it is the name of a company, a signing service may have signed with its own certificate; the person's name can then stand on the page or in the service's own record, and this tool checks neither. Ask the signer directly, or open the PDF in Adobe Acrobat Reader, which compares the issuer with a list of trusted issuers. This tool also does not check whether the certificate was cancelled: that means asking the company that issued it, and the question would tell it that somebody is checking this signer's certificate. So this tool does not ask, and sends nothing about the file or the signature.",
    },
    {
      q: "Is there anything that can change without this tool noticing?",
      a: "Yes, one thing: the signature's own place in the file. No signature can cover itself, so characters there can change while the signature still matches. So the tool says that what was signed is unchanged, and it does not speak for that one place, or for what a page shows from it.",
    },
    {
      q: "Why does it say that more stands after what was signed?",
      a: "Because the file goes on after the last byte that the signature covers. It can be a comment, a filled-in field, a second signature, the certificates and timestamps that some signing programs add, or only a blank line at the end. A swapped price is saved in the same way, so the tool does not guess which one it was. Press “Save the signed version” and compare it with the file you have. In Compare PDF, press Overlay pages: a comment or a filled-in field is not in its list of text changes. The card also says so when the signer set the PDF to allow only some changes after signing, or none.",
    },
    {
      q: "A second person signed. Did that break the first signature?",
      a: `No. Signing again adds to the file, so the first signature says that more stands after what was signed, and the last one can cover everything except itself. The first signature does not cover what came after it, so you can save its signed version, without what was added after it.`,
    },
    {
      q: "Why could my signature not be checked?",
      a: "The card says why. A common reason is SHA-1, an old method that is too weak today: a different document can be made to fit the same signature. Others are a kind of key that browsers cannot check, a damaged file, a download that stopped early, and a signature that leaves out part of the file.",
    },
    {
      q: "Can it check a picture of a signature?",
      a: "No. A drawn, typed or scanned signature is part of the page and has no certificate. Sign PDF makes that kind. If a PDF has no digital signature, this tool says so. If something in the file could be one and does not read, it says that instead.",
    },
  ],

  relatedGuides: ["how-to-check-if-a-signed-pdf-was-changed"],
};

export default content;
