// @vitest-environment node
/**
 * THE SIGNATURE GUIDES PROMISE NO SIGNATURE IMAGE DOWNLOAD AND NO CERTIFICATE.
 *
 * Audit catalogue-missing-tools#11 (2026-12-06) added "How to make an
 * electronic signature and sign a PDF", for the "signature generator"
 * search. Competitors' generators hand you a signature IMAGE; Sign PDF does
 * not, and its signature is visual, with no certificate. A page written for
 * that search is exactly where either promise would slip in, so:
 *
 *  - the claims are banned by SHAPE over every string of every guide whose
 *    primary tool is Sign PDF (discovered, not named);
 *  - the ban on a download claim stands only while its PROBE finds no
 *    download in the signature panel: the day the panel offers one, this
 *    goes red and the copy is reviewed, rather than the ban outliving the
 *    fact (CLAUDE.md rule 2: the exit names the property);
 *  - a FAQ question about downloading the signature must be answered "No"
 *    while the probe holds (a bare "No." has no words a shape can catch);
 *  - every label the guides quote in “…” is a label the panel shows.
 *
 * No shipped sentence ever had these shapes, so each pattern is exercised
 * by its positive control below: a ban on a future sentence, not a record of
 * a past one (as the size guides' banned-claims block says of its own).
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { guides } from "./catalog";
import {
  SIGNATURE_SOURCES,
  SIGNATURE_SOURCE_LABEL,
} from "@/lib/pdf/offered-kinds";

const subjects = guides.filter((g) => g.tools[0] === "sign-pdf");

function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === "object")
    return Object.values(value).flatMap(strings);
  return [];
}
const sentencesOf = (value: unknown) =>
  strings(value).flatMap((s) =>
    s
      .split(/(?<=[.?!:;])\s+/)
      .map((t) => t.trim())
      .filter(Boolean),
  );

const BANNED: Readonly<Record<string, RegExp>> = {
  "a signature image to download":
    /\b(?:download|save|export|get)\s+(?:your|the|a)\s+(?:\w+\s+)?signature\s+(?:as\s+(?:an?\s+)?)?(?:image|picture|png|jpe?g|transparent)\b/i,
  "a certificate signature made":
    /\b(?:is|makes?|creates?|adds?|applies|gives?)\s+(?:you\s+)?(?:a\s+)?(?:certificate[- ]based|certified|cryptographic|PKI)\b/i,
  "signed with a certificate":
    /\bsign(?:s|ed)?\s+(?:it\s+)?with\s+(?:a|your)\s+(?:certificate|digital\s+ID)\b/i,
  "legally binding": /\blegally[- ]binding\b/i,
};

/** The banned shapes `sentence` matches. Questions are asked, not claimed. */
function bannedIn(sentence: string): string[] {
  if (sentence.endsWith("?")) return [];
  return Object.entries(BANNED)
    .filter(([, re]) => re.test(sentence))
    .map(([name]) => name);
}

const PANEL = "src/components/tools/runner/editor/signature-panel.tsx";

/** THE PROPERTY: can a reader take the signature away as a file? */
function panelOffersDownload(source: string): boolean {
  return /\bdownload\b/i.test(source) || /\btoDataURL\s*\(/.test(source);
}

describe("signature guides promise no image download and no certificate", () => {
  const panel = readFileSync(PANEL, "utf8");

  it("finds the Sign PDF guides and reads the real panel (health checks)", () => {
    expect(subjects.map((g) => g.slug)).toEqual(
      expect.arrayContaining([
        "how-to-sign-a-pdf",
        "how-to-make-an-electronic-signature",
      ]),
    );
    expect(panel).toContain("Use signature");
    expect(panel).toContain("Save for next time");
  });

  it("the panel offers no download of the signature (the probe)", () => {
    expect(panelOffersDownload(panel)).toBe(false);
  });

  it("no Sign PDF guide makes a banned claim", () => {
    const found = subjects.flatMap((g) =>
      sentencesOf(g).flatMap((s) =>
        bannedIn(s).map((name) => `${g.slug}: ${name}: "${s}"`),
      ),
    );
    expect(found).toEqual([]);
  });

  it("a question about downloading the signature is answered No", () => {
    const asked = subjects.flatMap((g) =>
      g.faq.filter((f) => /\bdownload\b[^?]*\bsignature\b/i.test(f.question)),
    );
    expect(asked.length).toBeGreaterThan(0);
    for (const f of asked) expect(f.answer, f.question).toMatch(/^No\b/);
  });

  it("every label the guides quote is one the panel shows", () => {
    const labels = new Set(
      subjects.flatMap((g) =>
        [
          ...strings(g)
            .join(" ")
            .matchAll(/“([^”]+)”/g),
        ].map((m) => m[1]!),
      ),
    );
    const shown = (l: string) =>
      panel.includes(l) || Object.values(SIGNATURE_SOURCE_LABEL).includes(l);
    expect(labels.size).toBeGreaterThanOrEqual(4);
    expect([...labels].filter((l) => !shown(l))).toEqual([]);
    // "the third tab" is the picture tab.
    expect(SIGNATURE_SOURCES[2]).toBe("upload");
  });

  it("POSITIVE CONTROLS: each banned shape is caught, the honest sentences are not, and a download flips the probe", () => {
    expect(bannedIn("Download your signature as a transparent PNG.")).toEqual([
      "a signature image to download",
    ]);
    expect(bannedIn("Save the finished signature as an image.")).toEqual([
      "a signature image to download",
    ]);
    expect(bannedIn("Sign PDF creates a certificate-based signature.")).toEqual(
      ["a certificate signature made"],
    );
    expect(bannedIn("The PDF is signed with a digital ID.")).toEqual([
      "signed with a certificate",
    ]);
    expect(bannedIn("Your signature is legally binding.")).toEqual([
      "legally binding",
    ]);
    for (const honest of [
      "It is not given to you as a separate image file, and it is not a certificate-based digital signature; the last section says what that means.",
      "If a form or an organisation asks for a certificate-based digital signature, this does not make one.",
      "Your signature is not offered as a separate image file to download: it goes into the PDF you sign, and a saved one stays in this browser.",
      "It is an electronic signature, not a certificate-based digital signature: it shows your signature on the page but carries no certificate or digital ID.",
    ])
      expect(bannedIn(honest), honest).toEqual([]);
    expect(
      panelOffersDownload('<a download="signature.png">Download</a>'),
    ).toBe(true);
  });
});
