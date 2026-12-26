// @vitest-environment node
/**
 * THE SIGNATURE GUIDES PROMISE A SIGNATURE IMAGE ONLY WHILE THE CODE GIVES
 * ONE, AND NEVER A CERTIFICATE.
 *
 * Audit catalogue-missing-tools#11 (2026-12-06) added "Make an electronic
 * signature: draw, type or use a photo" (first titled "How to make an
 * electronic signature and sign a PDF", which competed with
 * how-to-sign-a-pdf). Competitors' signature generators hand you a signature
 * IMAGE; Sign PDF did not, so this file banned that claim, held the FAQ to
 * "No", and carried a PROBE that went red the day the page handed over any
 * file but the signed PDF.
 *
 * INVERTED 2026-12-23: that day came. The signature panel's "Download as
 * PNG" (signature-download.ts) gives the picture, the probe went red, and
 * the copy was rewritten with it. So now:
 *
 *  - every way the Sign PDF page hands over a file is listed, as the signed
 *    PDF or as the signature: a new one, or one that goes away, is red;
 *  - a FAQ question about downloading the signature is answered "Yes", which
 *    is true only because the signature's own site is in that list and found;
 *  - the certificate claims stay banned by SHAPE over every string of every
 *    guide whose primary tool is Sign PDF (discovered, not named);
 *  - every label the guides quote in “…” is a label the panel shows.
 *
 * No shipped sentence ever had these shapes, so each pattern is exercised
 * by its positive control below: a ban on a future sentence, not a record of
 * a past one (as the size guides' banned-claims block says of its own).
 */
import type * as TS from "typescript";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { guides } from "./catalog";
import { guidesSharingATool } from "./index";
import {
  SIGNATURE_SOURCES,
  SIGNATURE_SOURCE_LABEL,
} from "@/lib/pdf/offered-kinds";
import { getRunnerKind } from "@/lib/pdf/registry";
import { REPO_ROOT, rel, valueImportGraph } from "@/tests/spawn-sites";

const NL = String.fromCharCode(10);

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

/**
 * THE PROPERTY: what can a reader take away from Sign PDF as a file? Asked of every module the Sign PDF page runs,
 * not of one named file (CLAUDE.md rule 4).
 *
 * HISTORY (2026-12-06, review of #11): the first probe was
 * `/\bdownload\b/i || /\btoDataURL\(/` over signature-panel.tsx alone. It
 * missed `downloadBytes(png, "signature.png", "image/png")` — the way this
 * codebase actually downloads, since `\bdownload\b` cannot match inside
 * `downloadBytes` — and every other file of the runner. A reviewer's mutant
 * of exactly that stayed GREEN, so the guide's "No." would have gone stale
 * under a passing guard. The probe now reads the syntax tree of the whole
 * value-import graph and reports every way a file is handed over.
 *
 * The SET: `getRunnerKind("sign-pdf")` → the `case` in tool-runner.tsx that
 * renders it → the `dynamic(() => import(…))` that loads that component →
 * the value-import closure (`valueImportGraph`, which drops erased
 * `import type` edges). Every link is FATAL when missing.
 */
const ts = createRequire(import.meta.url)("typescript") as typeof TS;
const TOOL_RUNNER = path.join(
  REPO_ROOT,
  "src/components/tools/runner/tool-runner.tsx",
);

function signRunnerEntry(): string {
  const kind = getRunnerKind("sign-pdf");
  if (!kind) throw new Error("sign-pdf has no runner kind");
  const source = readFileSync(TOOL_RUNNER, "utf8");
  const component = new RegExp(`case "${kind}":\\s*return <(\\w+)`).exec(
    source,
  )?.[1];
  if (!component) throw new Error(`no case "${kind}" in tool-runner.tsx`);
  const spec = new RegExp(
    `const ${component} = dynamic\\(\\s*\\(\\) =>\\s*import\\("([^"]+)"\\)`,
  ).exec(source)?.[1];
  if (!spec) throw new Error(`no dynamic import for ${component}`);
  const file = path.join(path.dirname(TOOL_RUNNER), `${spec}.tsx`);
  if (!existsSync(file)) throw new Error(`${rel(file)} does not exist`);
  return file;
}

/**
 * Every place `source` hands a file to the reader: a call to a `download…`
 * function (`downloadBytes`, `downloadBlob`, …), an assignment to
 * `x.download`, a JSX `download` attribute (on `<a>` or on `<DownloadCta>`),
 * `setAttribute("download", …)`, `showSaveFilePicker`, `navigator.share` and
 * `window.open`. Comments and strings are not code, so the TREE is read.
 */
function downloadSites(fileName: string, text: string): string[] {
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    fileName.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const sites: string[] = [];
  const add = (node: TS.Node) =>
    sites.push(node.getText(source).replace(/\s+/g, " ").slice(0, 60));
  const nameOf = (e: TS.Expression): string =>
    ts.isIdentifier(e)
      ? e.text
      : ts.isPropertyAccessExpression(e)
        ? `${nameOf(e.expression)}.${e.name.text}`
        : "";
  const visit = (node: TS.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = nameOf(node.expression);
      const last = callee.split(".").pop() ?? "";
      const first = node.arguments[0];
      if (
        // `downloadBytes`, `downloadBlob`, … — not unicode-font's
        // `downloaded(…)`, which wraps a font fetch.
        /^download(?:[A-Z]\w*)?$/.test(last) ||
        /^(?:showSaveFilePicker|share)$/.test(last) ||
        callee === "window.open" ||
        (last === "setAttribute" &&
          first !== undefined &&
          ts.isStringLiteralLike(first) &&
          first.text === "download")
      )
        add(node);
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === "download"
    )
      add(node);
    else if (
      ts.isJsxAttribute(node) &&
      node.name.getText(source) === "download"
    )
      add(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return sites;
}

/**
 * The download sites the Sign PDF page has today, each the SIGNED PDF: the
 * editor's two `downloadBytes` calls (its result, named by
 * `signatureOutputName`), the helper they go through, `DownloadCta`'s
 * anchor attribute, and the result's Share on a phone (2026-12-26), which is
 * given the same output (held by the Share test below). Every entry must still be found (an entry nothing
 * matches is decoration), and any site NOT here turns the probe red, so a
 * new way to take the signature away is reviewed against the copy.
 */
const SIGNED_PDF_SITES: readonly string[] = [
  "src/components/intent/share-result.tsx: navigator.share({ files: shared })",
  "src/components/tools/runner/editor/editor-session.tsx: downloadBytes(out.bytes, name)",
  "src/components/tools/runner/editor/editor-session.tsx: downloadBytes(result.bytes, name)",
  "src/components/tools/runner/runner-kit.tsx: download={download}",
  "src/lib/pdf/browser.ts: anchor.download = filename",
  "src/lib/pdf/browser.ts: downloadBlob(new Blob([toArrayBuffer(bytes)], { type: mime }",
];

/** The signature on its own, as a picture (2026-12-23). */
const SIGNATURE_SITES: readonly string[] = [
  // The argument has a name since 2026-12-26: a drawing is waited for first.
  "src/components/tools/runner/editor/signature-panel.tsx: downloadSignature(what)",
  "src/components/tools/runner/editor/signature-panel.tsx: download()",
  "src/components/tools/runner/editor/signature-download.ts: anchor.download = `signature.${picture.format}`",
];
const KNOWN_SITES = [...SIGNED_PDF_SITES, ...SIGNATURE_SITES];

function signPdfDownloadSites(
  read: (file: string) => string = (f) => readFileSync(f, "utf8"),
): { graph: string[]; sites: string[] } {
  const graph = valueImportGraph([signRunnerEntry()]);
  const sites = graph.flatMap((file) =>
    downloadSites(file, read(file)).map((s) => `${rel(file)}: ${s}`),
  );
  return { graph: graph.map((f) => rel(f)), sites };
}

describe("signature guides promise the image the page gives, and no certificate", () => {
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

  it("Sign PDF hands over the signed PDF and the signature, and nothing else (the probe)", () => {
    const { graph, sites } = signPdfDownloadSites();
    // Health: the walk reached the runner, the editor, the panel and the
    // download helper, and is not implausibly small (218 modules on
    // 2026-12-06).
    expect(graph).toEqual(
      expect.arrayContaining([
        "src/components/tools/runner/sign-runner.tsx",
        "src/components/tools/runner/editor/editor-session.tsx",
        PANEL,
        "src/lib/pdf/browser.ts",
      ]),
    );
    expect(graph.length).toBeGreaterThan(100);
    // Both directions: every known site is still there, and nothing else.
    expect(KNOWN_SITES.filter((s) => !sites.includes(s))).toEqual([]);
    expect(sites.filter((s) => !KNOWN_SITES.includes(s))).toEqual([]);
  });

  // The site above is in a shared module, so its presence says nothing of
  // WHAT is shared here. Every Share the page draws is a result's own output,
  // and the one result of the Sign PDF editor is the signed PDF.
  it("Share on the Sign PDF page is given the signed PDF, never the signature", () => {
    const drawn = (file: string, name: RegExp, attribute: string) => {
      const source = ts.createSourceFile(
        file,
        readFileSync(path.join(REPO_ROOT, file), "utf8"),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX,
      );
      const found: string[] = [];
      const visit = (node: TS.Node): void => {
        if (
          (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
          name.test(node.tagName.getText(source))
        )
          found.push(
            node.attributes.properties
              .filter((p) => p.name?.getText(source) === attribute)
              .map((p) => p.getText(source))
              .join() || "(none)",
          );
        ts.forEachChild(node, visit);
      };
      visit(source);
      return found;
    };
    const { graph } = signPdfDownloadSites();
    const shares = graph.flatMap((file) =>
      file.endsWith(".tsx")
        ? drawn(file, /(?:^|\.)ShareResult$/, "output").map(
            (output) => `${file}: ${output}`,
          )
        : [],
    );
    expect(shares.sort()).toEqual([
      "src/components/tools/runner/runner-kit.tsx: output={made}",
      "src/components/tools/runner/runner-kit.tsx: output={output}",
    ]);
    const results = graph
      .filter((f) => f.includes("/runner/editor/") && f.endsWith(".tsx"))
      .flatMap((f) =>
        drawn(f, /^(?:ResultPanel|ResultCard|RunEnding)$/, "output"),
      );
    expect(results).toEqual(["output={outputFile(result.bytes, name)}"]);
  });

  it("the two Sign PDF guides do not share a title search, and link each other", () => {
    const [sign, make] = [
      "how-to-sign-a-pdf",
      "how-to-make-an-electronic-signature",
    ].map((slug) => subjects.find((g) => g.slug === slug)!);
    // The new page competed with "How to sign a PDF" through "and sign a
    // PDF" in its title (review of #11): its title names what only it does.
    expect(make!.title).not.toMatch(/\bsign a PDF\b/i);
    expect(guidesSharingATool(sign!).map((g) => g.slug)).toContain(make!.slug);
    expect(guidesSharingATool(make!).map((g) => g.slug)).toContain(sign!.slug);
  });

  /**
   * Each signature source's names a step may quote: its tab label, and the
   * title of the box its tab shows, read from the panel. The picture tab's
   * label is "Upload", which an in-browser guide may not say (catalog.test's
   * upload ban: on a page whose file never leaves the device, the word reads
   * as sending it), so for that source the box's own title is how a step
   * points at it (without the ", or" that leads into the box's browse
   * link). Review of #11 (2026-12-06): the step said "the third tab", which
   * is neither.
   */
  const sourceNames = (source: (typeof SIGNATURE_SOURCES)[number]) => {
    const box = new RegExp(
      `source === "${source}" && \\([\\s\\S]*?title="([^"]+)"`,
    )
      .exec(panel)?.[1]
      ?.replace(/,\s*or$/, "");
    return [SIGNATURE_SOURCE_LABEL[source], ...(box ? [box] : [])];
  };

  it("each step that offers a signature source names it as the panel shows it", () => {
    // Health: the picture tab's box title is read from the panel.
    expect(sourceNames("upload").length).toBe(2);
    // "the tab after “Type”" is the picture tab: the panel draws its tabs
    // in SIGNATURE_SOURCES order.
    expect(panel).toContain("{SIGNATURE_SOURCES.map((s) => (");
    const after = (label: string) =>
      SIGNATURE_SOURCES[
        SIGNATURE_SOURCES.findIndex(
          (s) => SIGNATURE_SOURCE_LABEL[s] === label,
        ) + 1
      ];
    const walking = subjects.filter((g) =>
      Object.values(SIGNATURE_SOURCE_LABEL).some((l) =>
        g.steps.some((s) => s.includes(`“${l}”`)),
      ),
    );
    expect(walking.map((g) => g.slug)).toContain(
      "how-to-make-an-electronic-signature",
    );
    const unnamed = (steps: string) =>
      SIGNATURE_SOURCES.filter(
        (s) => !sourceNames(s).some((n) => steps.includes(`“${n}”`)),
      );
    const ordinal = /\b(?:first|second|third|fourth|last) tab\b/i;
    for (const g of walking) {
      const steps = g.steps.join(" ");
      expect(unnamed(steps), g.slug).toEqual([]);
      expect(steps, g.slug).not.toMatch(ordinal);
      // A step that points at "the tab after “X”" and names the picture
      // box means the picture tab.
      for (const m of steps.matchAll(/the tab after “([^”]+)”/g))
        expect(after(m[1]!), `${g.slug}: the tab after “${m[1]}”`).toBe(
          "upload",
        );
    }
    expect(after(SIGNATURE_SOURCE_LABEL.draw)).toBe("type");
    // POSITIVE CONTROL: the step as first shipped.
    const shipped =
      "To use the signature you sign with on paper, write it in dark ink on plain white paper, take a photo or scan of it, and pick that image on the third tab.";
    expect(unnamed(shipped)).toContain("upload");
    expect(shipped).toMatch(ordinal);
  });

  it("no Sign PDF guide makes a banned claim", () => {
    const found = subjects.flatMap((g) =>
      sentencesOf(g).flatMap((s) =>
        bannedIn(s).map((name) => `${g.slug}: ${name}: "${s}"`),
      ),
    );
    expect(found).toEqual([]);
  });

  // WAS "is answered No" until the panel's download shipped. The probe above
  // is what makes "Yes" safe to say: without the site, it is red.
  it("a question about downloading the signature is answered Yes, and names the button", () => {
    const asked = subjects.flatMap((g) =>
      g.faq.filter((f) => /\bdownload\b[^?]*\bsignature\b/i.test(f.question)),
    );
    expect(asked.length).toBeGreaterThan(0);
    for (const f of asked) {
      expect(f.answer, f.question).toMatch(/^Yes\b/);
      expect(f.answer, f.question).toContain("“Download as PNG”");
    }
    expect(panel).toContain("Download as PNG");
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
  });

  it("POSITIVE CONTROLS: each banned shape is caught, and the honest sentences are not", () => {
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
      "You can also download it on its own as a PNG with a see-through background. It is not a certificate-based digital signature; the last section says what that means.",
      "If a form or an organisation asks for a certificate-based digital signature, this does not make one.",
      "It is an electronic signature, not a certificate-based digital signature: it shows your signature on the page but carries no certificate or digital ID.",
    ])
      expect(bannedIn(honest), honest).toEqual([]);
  });

  // Six mutants, and each walks the whole Sign PDF page's module graph, so
  // this grows with the editor. CI: 2953, 3613 and 4271 ms on main (runs
  // 49004336380, 48995216452, 48987286015), then 5011 ms of the 5 s default
  // on PR #432 (run 49007520857), which grew the editor and its export.
  // 20 s is 4x the slowest seen.
  it(
    "POSITIVE CONTROLS: the probe sees each way a signature could be handed over, in any module of the page",
    { timeout: 20_000 },
    () => {
      const panelFile = path.join(REPO_ROOT, PANEL);
      const mutants: Record<string, readonly string[]> = {
        // The reviewer's mutant, in shape: the codebase's own helper.
        downloadBytes: [
          `import { downloadBytes } from "@/lib/pdf/browser";`,
          `export function SaveSignaturePng({ png }: { png: Uint8Array }) {`,
          `  return <button onClick={() => downloadBytes(png, "signature.png", "image/png")}>Save as PNG</button>;`,
          `}`,
        ],
        anchor: [
          `export const A = ({ url }: { url: string }) => <a href={url} download="signature.png">Save</a>;`,
        ],
        cta: [
          `export const B = ({ url }: { url: string }) => <DownloadCta href={url} download="signature.png">Save</DownloadCta>;`,
        ],
        assigned: [
          `export function c(a: HTMLAnchorElement) { a.download = "signature.png"; }`,
        ],
        attribute: [
          `export function d(a: HTMLAnchorElement) { a.setAttribute("download", "signature.png"); }`,
        ],
        share: [
          `export function e(f: File) { void navigator.share({ files: [f] }); }`,
        ],
      };
      for (const [name, extra] of Object.entries(mutants)) {
        const { sites } = signPdfDownloadSites((f) =>
          f === panelFile
            ? [readFileSync(f, "utf8"), ...extra].join(NL)
            : readFileSync(f, "utf8"),
        );
        expect(
          sites.filter((s) => !KNOWN_SITES.includes(s)),
          name,
        ).toHaveLength(1);
      }
      // Comments and strings are not code: the toolbar's "Apply & download"
      // sentence and runner-kit's docblock about `<a download>` are not sites.
      expect(
        downloadSites(
          "x.tsx",
          [`// a.download = "x"`, `const s = "<a download>";`].join(NL),
        ),
      ).toEqual([]);
    },
  );
});
