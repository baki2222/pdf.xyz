// @vitest-environment node
/**
 * Page markers through the COMPOSED chain: stub extractor → `runTranslate` →
 * the ZIP at artifacts[0] and the PDF renderer's INPUT (a recording
 * `deps.pdf.render`). Not the units: `./page-map`'s corpus and the planner's
 * properties are proven elsewhere; this file proves the path through them
 * drops nothing and adds nothing.
 *
 * Two provider arms over every document:
 *
 *  - ECHO returns the segment between the `---` delimiters verbatim. The
 *    recorded segments carry the markers, the render input is one body per
 *    page headed "Page 1".."Page n", and `meta.pageMap.verified === marked`.
 *  - MARKER-STRIPPING returns the segment with every `separatorFor(n)` put
 *    back to `PAGE_JOIN` (built from `./page-markers`, never a typed
 *    pattern). The render input keeps one range body per chunk, and
 *    `fellBack.missing === marked`.
 *
 * For both, translation.txt is the render input's parts, each body under the
 * heading the PDF gives it (P3, since 2026-11-29, audit wave 2
 * translate-pdf#5; until then the two arms' files were byte-identical and
 * translation.txt was main's shape — the delivered pages' sent
 * text joined by "\n\n" with the gaps written by main's `gapMarkdown`), and with
 * those headings taken out it is still main's text, and neither file nor the typeset PDF text holds "pdfxyz" in its NFKC form (P5).
 *
 * The documents: the S3 reading-order pairs as one document (one chunk at the
 * shipped ceiling, several under a small one), and a 12-page document,
 * uncapped and under a cap that withholds pages.
 *
 * Plus the D2 request shapes (the marker instruction on a marked segment
 * with and without a part clause; main's literal on every other), and the D7
 * strip-then-judge rule for a reply of nothing but markers.
 */
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { PAGE_JOIN, type ExtractedPdfText } from "@/lib/pdf/text";
import type {
  AiCompletionRequest,
  AiCompletionResult,
  AiProvider,
} from "../ai/provider";
import {
  concatReadingOrderPairs,
  discoverReadingOrderPairs,
} from "@/tests/reading-order-pairs";
import {
  TRANSLATE_CHARS_PER_OUTPUT_TOKEN,
  TRANSLATE_DEFAULT_MAX_OUTPUT_TOKENS,
  translateMaxInputChars,
} from "@/lib/jobs/translate-limits";
import type { AiPageMapMeta } from "@/lib/jobs/ai-results";
import { gapMarkdown, partsToZipText } from "./assembly";
import { capPagesToDelivery, type DeliveryLimit } from "./chunking";
import {
  pageMarkerClause,
  runTranslate,
  type TranslateDeps,
  type TranslateRun,
} from "./engine";
import { markerFor, separatorFor } from "./page-markers";
import {
  composeReadingOrderExtractor,
  translatePageBlocks,
  type TranslateExtractor,
} from "./reading-order";
import { pageRangeLabel, typesetText, type TypesetInput } from "./typeset";

const NL = String.fromCharCode(10);
const OPEN = `${NL}---${NL}`;
const CLOSE = `${NL}---`;
const OPTIONS = { targetLanguage: "fr", sourceLanguage: "auto" } as const;
const INPUT = new Uint8Array([1, 2, 3]);
const NOW = () => "2026-11-16T00:00:00.000Z";
/** Far above any page number a document here carries. */
const MAX_PAGE = 999;

/** P5: NFKC, whitespace and `\p{Cf}` removed, then /pdfxyz/i (review minor 1). */
const nfkcBrand = (text: string) =>
  /pdfxyz/i.test(text.normalize("NFKC").replace(/[\s\p{Cf}]/gu, ""));

function segmentOf(request: AiCompletionRequest): string {
  const content = request.messages[0]!.content;
  const open = content.indexOf(OPEN);
  const close = content.lastIndexOf(CLOSE);
  if (open < 0 || close <= open) throw new Error("no delimited segment");
  return content.slice(open + OPEN.length, close);
}

/** Every separator put back to the PAGE_JOIN it replaced, from separatorFor. */
function stripSeparators(segment: string): string {
  let out = segment;
  for (let n = 1; n <= MAX_PAGE; n += 1)
    out = out.split(separatorFor(n)).join(PAGE_JOIN);
  return out;
}

type Recording = AiProvider & { calls: AiCompletionRequest[] };

function providerAnswering(
  answer: (segment: string, i: number) => AiCompletionResult,
): Recording {
  const calls: AiCompletionRequest[] = [];
  return {
    id: "anthropic",
    model: "claude-sonnet-5",
    calls,
    async complete(request) {
      calls.push(request);
      return answer(segmentOf(request), calls.length - 1);
    },
  };
}

const ok = (text: string): AiCompletionResult => ({
  ok: true,
  text,
  model: "claude-sonnet-5",
  usage: { inputTokens: 10, outputTokens: 5 },
});
const echo = () => providerAnswering((segment) => ok(segment));
const stripping = () =>
  providerAnswering((segment) => ok(stripSeparators(segment)));

/** A renderer that records its input and prints nothing. */
function recordingPdf() {
  const inputs: TypesetInput[] = [];
  const pdf: NonNullable<TranslateDeps["pdf"]> = {
    languages: () => new Set(["fr"]),
    render: async ({ input }) => {
      inputs.push(input);
      return { ok: true, bytes: new Uint8Array([37, 80, 68, 70]), pages: 1 };
    },
  };
  return { pdf, inputs };
}

async function zipText(run: TranslateRun) {
  if (!run.ok) throw new Error(`run failed: ${run.kind} ${run.message}`);
  const zip = await JSZip.loadAsync(run.output);
  return {
    md: await zip.file("translation.md")!.async("string"),
    txt: await zip.file("translation.txt")!.async("string"),
  };
}

function invariants(map: AiPageMapMeta) {
  const f = map.fellBack;
  expect(map.marked + f.collision + f.budget).toBe(map.multiPageChunks);
  expect(map.verified + f.missing + f.order + f.empty + map.unanswered).toBe(
    map.marked,
  );
}

interface Doc {
  readonly name: string;
  readonly extract: TranslateExtractor;
  readonly limits: TranslateDeps["limits"];
}

const PAIRS = discoverReadingOrderPairs();
const PAIRS_DOC = concatReadingOrderPairs(PAIRS);
const pairsExtract = composeReadingOrderExtractor(
  async () => PAIRS_DOC.layout,
  async () => PAIRS_DOC.flow,
);

/** Twelve pages, each holding words unique to it, ~1,500 characters each. */
function twelvePages(): ExtractedPdfText {
  const pages = Array.from({ length: 12 }, (_, i) => {
    const words = Array.from(
      { length: 190 },
      (_, w) => `p${i + 1}w${w}${w % 11 === 10 ? "." : ""}`,
    );
    const text = words.join(" ");
    return { pageNumber: i + 1, text, characterCount: text.length };
  });
  const text = pages.map((p) => p.text).join(PAGE_JOIN);
  return {
    pageCount: pages.length,
    pages,
    text,
    characterCount: text.length,
    hasText: true,
  };
}
const TWELVE = twelvePages();
const twelveExtract: TranslateExtractor = async () => TWELVE;
const firstNine = TWELVE.pages
  .slice(0, 9)
  .reduce((n, p) => n + p.text.length, 0);

const DOCS: readonly Doc[] = [
  { name: "S3 pairs, shipped ceiling", extract: pairsExtract, limits: {} },
  {
    name: "S3 pairs, ~1,000-character ceiling",
    extract: pairsExtract,
    limits: {
      maxOutputTokens: Math.ceil(1_000 / TRANSLATE_CHARS_PER_OUTPUT_TOKEN),
    },
  },
  { name: "12 pages, uncapped", extract: twelveExtract, limits: {} },
  {
    name: "12 pages, a cap that withholds pages 10-12",
    extract: twelveExtract,
    // Enough slack over nine pages for every marker they need.
    limits: { delivery: { characters: firstNine + 400 } },
  },
];

/** What the engine plans, from the same inputs: the oracle for page-sets. */
async function planFor(doc: Doc) {
  const extracted = await doc.extract(INPUT);
  const { blocks } = translatePageBlocks(extracted.pages);
  const ceiling = translateMaxInputChars(
    doc.limits?.maxOutputTokens ?? TRANSLATE_DEFAULT_MAX_OUTPUT_TOKENS,
  );
  const limit: DeliveryLimit = doc.limits?.delivery ?? {
    characters: Number.POSITIVE_INFINITY,
  };
  const capped = capPagesToDelivery(blocks, ceiling, limit);
  const sent = new Map(blocks.map((b) => [b.pageNumber, b.send ?? b.text]));
  return { capped, sent, limit };
}

/**
 * main's translation.txt for a job with no empty reply: the delivered pages'
 * sent text joined by "\n\n", and the withheld gap (when there is one) by
 * main's `gapMarkdown`. Written from the plan's page lists, never from a body.
 */
function mainShape(plan: Awaited<ReturnType<typeof planFor>>): string {
  const pages = plan.capped.plan.chunks.flatMap((c) => c.pages);
  const bodies = pages.map((n) => plan.sent.get(n)!).join(NL + NL);
  const withheld = plan.capped.withheldPages;
  if (withheld.length === 0) return bodies;
  return (
    bodies +
    NL +
    NL +
    gapMarkdown({
      kind: "gap",
      reason: "withheld",
      pages: withheld,
      boundBy: plan.capped.boundBy!,
      limit: plan.limit,
      chosen: null,
    })
  );
}

describe("page markers through runTranslate, the ZIP and the render input", () => {
  it("health: the S3 pairs are discovered and every document plans a marked chunk", async () => {
    expect(PAIRS.length).toBeGreaterThanOrEqual(12);
    for (const doc of DOCS) {
      const { capped } = await planFor(doc);
      expect(
        capped.plan.chunks.some((c) => c.marked),
        `${doc.name}: no marked chunk`,
      ).toBe(true);
      expect(capped.plan.oversize, doc.name).toHaveLength(0);
    }
    const withheld = await planFor(DOCS[3]!);
    expect(withheld.capped.withheldPages).toEqual([10, 11, 12]);
  });

  for (const doc of DOCS) {
    it(`${doc.name}: echo heads page by page, stripping heads by range, and the ZIP is headed as the PDF is`, async () => {
      const plan = await planFor(doc);
      const chunks = plan.capped.plan.chunks;
      const marked = chunks.filter((c) => c.marked).length;

      const echoed = echo();
      const echoPdf = recordingPdf();
      const viaEcho = await runTranslate(INPUT, OPTIONS, {
        extract: doc.extract,
        provider: echoed,
        now: NOW,
        limits: doc.limits,
        pdf: echoPdf.pdf,
      });
      const stripped = stripping();
      const stripPdf = recordingPdf();
      const viaStrip = await runTranslate(INPUT, OPTIONS, {
        extract: doc.extract,
        provider: stripped,
        now: NOW,
        limits: doc.limits,
        pdf: stripPdf.pdf,
      });
      expect(viaEcho.ok && viaStrip.ok, doc.name).toBe(true);
      if (!viaEcho.ok || !viaStrip.ok) return;

      // The wire: one call per chunk, and the marked segments carry their
      // markers, in order.
      expect(echoed.calls).toHaveLength(chunks.length);
      for (const [i, chunk] of chunks.entries()) {
        const segment = segmentOf(echoed.calls[i]!);
        expect(segment, `${doc.name} #${i}`).toBe(chunk.text);
        for (const page of chunk.pages.slice(1))
          expect(segment.includes(markerFor(page)), `${doc.name} #${i}`).toBe(
            chunk.marked,
          );
      }

      // The meta.
      expect(viaEcho.meta.pageMap.marked).toBe(marked);
      expect(viaEcho.meta.pageMap.verified).toBe(marked);
      expect(viaStrip.meta.pageMap.marked).toBe(marked);
      expect(viaStrip.meta.pageMap.verified).toBe(0);
      expect(viaStrip.meta.pageMap.fellBack.missing).toBe(marked);
      invariants(viaEcho.meta.pageMap);
      invariants(viaStrip.meta.pageMap);

      // The render input: echo is one body per delivered page; stripping is
      // one body per chunk.
      const delivered = chunks.flatMap((c) => c.pages);
      const headings = (input: TypesetInput) =>
        input.parts
          .filter((p) => p.kind === "body")
          .map((p) => pageRangeLabel(p.pages, null));
      expect(echoPdf.inputs).toHaveLength(1);
      expect(stripPdf.inputs).toHaveLength(1);
      expect(headings(echoPdf.inputs[0]!)).toEqual(
        delivered.map((n) => `Page ${n}`),
      );
      expect(headings(stripPdf.inputs[0]!)).toEqual(
        chunks.map((c) => pageRangeLabel(c.pages, null)),
      );
      // Each page's body is its own sent text, line for line: nothing moved
      // across a page. INVERTED 2026-12-27: it was the sent text byte for
      // byte, which pinned a flow page's paragraphs to single line breaks
      // that Markdown closes up (`./paragraph-breaks`). The end of a line is
      // left out: a table's rows carry Markdown's own break there, two spaces.
      const linesOf = (text: string) =>
        text
          .split(NL)
          .map((line) => line.trimEnd())
          .filter((line) => line !== "");
      for (const part of echoPdf.inputs[0]!.parts)
        if (part.kind === "body")
          expect(linesOf(part.text)).toEqual(
            linesOf(plan.sent.get(part.pages[0]!)!),
          );
      expect(
        echoPdf.inputs[0]!.parts.filter((p) => p.kind === "gap").length,
      ).toBe(plan.capped.withheldPages.length > 0 ? 1 : 0);

      // P3 (INVERTED 2026-11-29, audit wave 2 translate-pdf#5): the ZIP is
      // headed as the PDF is, from the same parts. Was: "the ZIP is main's,
      // and the same under both arms" (sha(a.txt) === sha(b.txt), a.txt ===
      // mainShape(plan)), which pinned the undivided ZIP.
      const a = await zipText(viaEcho);
      const b = await zipText(viaStrip);
      expect(a.txt).toBe(partsToZipText(echoPdf.inputs[0]!.parts, "txt"));
      expect(b.txt).toBe(partsToZipText(stripPdf.inputs[0]!.parts, "txt"));
      expect(a.md).toContain(partsToZipText(echoPdf.inputs[0]!.parts, "md"));
      expect(b.md).toContain(partsToZipText(stripPdf.inputs[0]!.parts, "md"));
      // Every body's heading, found in the file as its own line directly
      // above that body's text, in page order (the page text can itself
      // hold a line that starts "Page", so lines alone are not counted).
      const headedInOrder = (txt: string, parts: TypesetInput["parts"]) => {
        let from = 0;
        for (const part of parts) {
          if (part.kind !== "body") continue;
          const at = txt.indexOf(
            `${pageRangeLabel(part.pages, null)}${NL}${NL}${part.text}`,
            from,
          );
          if (at < from) return false;
          from = at + 1;
        }
        return true;
      };
      const bodies = (parts: TypesetInput["parts"]) =>
        parts.filter((p) => p.kind === "body").length;
      expect(headedInOrder(a.txt, echoPdf.inputs[0]!.parts)).toBe(true);
      expect(headedInOrder(b.txt, stripPdf.inputs[0]!.parts)).toBe(true);
      // The arms differ as their PDFs do: one heading a page against one a run.
      expect(bodies(echoPdf.inputs[0]!.parts)).toBeGreaterThan(
        bodies(stripPdf.inputs[0]!.parts),
      );
      // Control: the echo arm's headings are not in the strip arm's file.
      expect(headedInOrder(b.txt, echoPdf.inputs[0]!.parts)).toBe(false);
      // With the headings taken out, the text is still main's.
      const unheaded = (txt: string) =>
        txt
          .split(NL + NL)
          .filter(
            // A label and nothing more: one page prints "Page 1 of 1".
            (block) => !/^Pages? [0-9]+(?:[^0-9a-z]+[0-9]+)*$/.test(block),
          )
          .join(NL + NL);
      expect(linesOf(unheaded(a.txt))).toEqual(linesOf(mainShape(plan)));
      expect(linesOf(unheaded(b.txt))).toEqual(linesOf(mainShape(plan)));

      // P5 (this document holds no "pdfxyz"): no reader sees a marker.
      for (const text of [
        a.txt,
        a.md,
        b.txt,
        b.md,
        typesetText(echoPdf.inputs[0]!),
        typesetText(stripPdf.inputs[0]!),
      ])
        expect(nfkcBrand(text), doc.name).toBe(false);
    });
  }
});

// ── the requests (D2) ────────────────────────────────────────────────────────

/** A plain extractor over these page texts. */
function pagesOf(texts: readonly string[]): TranslateExtractor {
  const pages = texts.map((text, i) => ({
    pageNumber: i + 1,
    text,
    characterCount: text.length,
  }));
  const text = texts.join(PAGE_JOIN);
  return async () => ({
    pageCount: pages.length,
    pages,
    text,
    characterCount: text.length,
    hasText: true,
  });
}

const SHORT = ["Alder one.", "Birch two.", "Cedar three."];

async function requestsFor(
  extract: TranslateExtractor,
  extra: Partial<TranslateDeps> = {},
  options: Parameters<typeof runTranslate>[1] = OPTIONS,
) {
  const provider = echo();
  const run = await runTranslate(INPUT, options, {
    extract,
    provider,
    now: NOW,
    ...extra,
  });
  return { run, contents: provider.calls.map((c) => c.messages[0]!.content) };
}

describe("the marker instruction (D2): only on a marked segment, and main's literal on every other", () => {
  it("a multi-page document that fits ONE chunk (no part clause) carries the instruction", async () => {
    const { contents } = await requestsFor(pagesOf(SHORT));
    expect(contents).toEqual([
      `Translate the following document.${pageMarkerClause(2)}${NL}${NL}---${NL}` +
        `Alder one.${separatorFor(2)}Birch two.${separatorFor(3)}Cedar three.${NL}---`,
    ]);
    expect(pageMarkerClause(2)).toBe(
      ` Lines such as ${markerFor(2)} mark where a page of the original begins: copy each one exactly as it is, on a line of its own, in the same place, and do not translate it.`,
    );
  });

  it("a marked segment of a MANY-part job carries it after the part clause, naming its own first marked page", async () => {
    // Nine ~260-character pages under a ~1,000-character ceiling: 3 parts.
    const texts = Array.from({ length: 9 }, (_, i) =>
      `Page ${i + 1} words `.repeat(20).trim(),
    );
    const limits = {
      maxOutputTokens: Math.ceil(1_000 / TRANSLATE_CHARS_PER_OUTPUT_TOKEN),
    };
    const { run, contents } = await requestsFor(pagesOf(texts), { limits });
    expect(run.ok).toBe(true);
    expect(contents.length).toBeGreaterThan(1);
    let markedSeen = 0;
    for (const [i, content] of contents.entries()) {
      const part = ` (This is part ${i + 1} of ${contents.length} of one document; translate only the text given, and do not add any note about it being a part.)`;
      const segment = content.slice(
        content.indexOf(OPEN) + OPEN.length,
        content.lastIndexOf(CLOSE),
      );
      const first = Array.from({ length: 9 }, (_, n) => n + 1).find((n) =>
        segment.includes(separatorFor(n)),
      );
      if (first === undefined) {
        expect(content).toBe(
          `Translate the following document.${part}${NL}${NL}---${NL}${segment}${NL}---`,
        );
      } else {
        markedSeen += 1;
        expect(content).toBe(
          `Translate the following document.${part}${pageMarkerClause(first)}${NL}${NL}---${NL}${segment}${NL}---`,
        );
      }
    }
    expect(markedSeen, "health: a marked part").toBeGreaterThan(1);
  });

  it("a one-page document: main's literal", async () => {
    const { contents } = await requestsFor(pagesOf(["Alder one."]));
    expect(contents).toEqual([
      `Translate the following document.${NL}${NL}---${NL}Alder one.${NL}---`,
    ]);
  });

  it("a collision segment (a page quoting a marker): main's literal, joined by PAGE_JOIN", async () => {
    const quoted = `Our docs show ${markerFor(2)} as an example.`;
    const { run, contents } = await requestsFor(
      pagesOf(["Alder one.", quoted]),
    );
    expect(contents).toEqual([
      `Translate the following document.${NL}${NL}---${NL}Alder one.${PAGE_JOIN}${quoted}${NL}---`,
    ]);
    // Its reply is untouched: the echo carries the document's own marker.
    if (!run.ok) throw new Error("run failed");
    expect(run.meta.pageMap.fellBack.collision).toBe(1);
    expect((await zipText(run)).txt).toBe(
      `${pageRangeLabel([1, 2], null)}${NL}${NL}Alder one.${PAGE_JOIN}${quoted}`,
    );
  });

  it("instructions that hold the brand: every multi-page chunk is main's literal (collision)", async () => {
    const { run, contents } = await requestsFor(
      pagesOf(SHORT),
      {},
      {
        ...OPTIONS,
        instructions: "Keep the word PDFXYZ as it is",
      },
    );
    expect(contents).toEqual([
      `Translate the following document.${NL}${NL}---${NL}${SHORT.join(PAGE_JOIN)}${NL}---`,
    ]);
    if (!run.ok) throw new Error("run failed");
    expect(run.meta.pageMap.fellBack.collision).toBe(1);
    expect(run.meta.pageMap.marked).toBe(0);
  });

  it("a budget-fallback segment: main's literal", async () => {
    const total = SHORT.reduce((n, t) => n + t.length, 0);
    // The whole document fits the cap, and 20 characters of slack pay for
    // no marker (the cheapest costs 21).
    const { run, contents } = await requestsFor(pagesOf(SHORT), {
      limits: { delivery: { characters: total + 20 } },
    });
    expect(contents).toEqual([
      `Translate the following document.${NL}${NL}---${NL}${SHORT.join(PAGE_JOIN)}${NL}---`,
    ]);
    if (!run.ok) throw new Error("run failed");
    expect(run.meta.pageMap.fellBack.budget).toBe(1);
    expect(run.meta.delivery).toBeUndefined();
  });

  it("an unchunked document (no page structure): main's literal", async () => {
    const text = "Alder one. Birch two.";
    const { contents } = await requestsFor(async () => ({
      pageCount: 2,
      pages: [],
      text,
      characterCount: text.length,
      hasText: true,
    }));
    expect(contents).toEqual([
      `Translate the following document.${NL}${NL}---${NL}${text}${NL}---`,
    ]);
  });
});

// ── strip, then judge (D7) ──────────────────────────────────────────────────

describe("a reply of nothing but markers is unanswered, judged on the STRIPPED text", () => {
  const markersOnly = (segment: string) =>
    ok(
      Array.from({ length: MAX_PAGE }, (_, n) => n + 1)
        .filter((n) => segment.includes(separatorFor(n)))
        .map((n) => markerFor(n))
        .join(NL + NL),
    );

  it("a single marked call: the empty-translation failure, carrying pageMap with unanswered 1", async () => {
    const provider = providerAnswering((segment) => markersOnly(segment));
    const run = await runTranslate(INPUT, OPTIONS, {
      extract: pagesOf(SHORT),
      provider,
      now: NOW,
    });
    expect(provider.calls).toHaveLength(1);
    // Health: the reply was not empty RAW.
    expect(markersOnly(segmentOf(provider.calls[0]!))).toMatchObject({
      text: `${markerFor(2)}${NL}${NL}${markerFor(3)}`,
    });
    expect(run.ok).toBe(false);
    if (run.ok) return;
    expect(run.message).toBe("The AI provider returned an empty translation.");
    expect(run.pageMap).toEqual({
      multiPageChunks: 1,
      marked: 1,
      verified: 0,
      unanswered: 1,
      fellBack: { collision: 0, budget: 0, missing: 0, order: 0, empty: 0 },
      markerCharacters: 42,
    });
  });

  it("one marked part of many: a hole (interrupted gap), never a heading over nothing", async () => {
    const texts = Array.from({ length: 9 }, (_, i) =>
      `Page ${i + 1} words `.repeat(20).trim(),
    );
    const { pdf, inputs } = recordingPdf();
    const provider = providerAnswering((segment, i) =>
      i === 0 ? markersOnly(segment) : ok(segment),
    );
    const run = await runTranslate(INPUT, OPTIONS, {
      extract: pagesOf(texts),
      provider,
      now: NOW,
      pdf,
      limits: {
        maxOutputTokens: Math.ceil(1_000 / TRANSLATE_CHARS_PER_OUTPUT_TOKEN),
      },
    });
    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(segmentOf(provider.calls[0]!).includes(separatorFor(2))).toBe(true);
    expect(run.meta.pageMap.unanswered).toBe(1);
    invariants(run.meta.pageMap);
    const first = inputs[0]!.parts[0]!;
    expect(first.kind).toBe("gap");
    expect(first.kind === "gap" && first.reason).toBe("interrupted");
    expect(nfkcBrand(typesetText(inputs[0]!))).toBe(false);
  });
});

// ── a marker glued into text with no spaces (the composed chain) ────────────

describe("a marker glued into unspaced text: every word reaches the ZIP and the render input", () => {
  const cp = (...codes: number[]) => String.fromCodePoint(...codes);
  // Japanese and Thai page texts, from code points; no space between words.
  const ja1 = cp(
    0x3053,
    0x308c,
    0x306f,
    0x4e00,
    0x30da,
    0x30fc,
    0x30b8,
    0x3002,
  );
  const ja2 = cp(
    0x3053,
    0x308c,
    0x306f,
    0x4e8c,
    0x30da,
    0x30fc,
    0x30b8,
    0x3002,
  );
  const th1 = cp(0x0e2b, 0x0e19, 0x0e49, 0x0e32, 0x0e41, 0x0e23, 0x0e01);
  const th2 = cp(0x0e2b, 0x0e19, 0x0e49, 0x0e32, 0x0e2a, 0x0e2d, 0x0e07);
  const lenticular = (inner: string) => `${cp(0x3010)}${inner}${cp(0x3011)}`;

  for (const [name, first, second, glue] of [
    [
      "Japanese, re-bracketed in lenticular brackets",
      ja1,
      ja2,
      lenticular("PDFXYZ_PAGE_2"),
    ],
    ["Thai, brackets dropped", th1, th2, "PDFXYZ_PAGE_2"],
  ] as const) {
    it(`${name}: missing, and the second page's words survive`, async () => {
      // The model glues the marker to both neighbours: no whitespace at all.
      const provider = providerAnswering((segment) =>
        ok(segment.split(separatorFor(2)).join(glue)),
      );
      const { pdf, inputs } = recordingPdf();
      const run = await runTranslate(INPUT, OPTIONS, {
        extract: pagesOf([first, second]),
        provider,
        now: NOW,
        pdf,
      });
      // Health: the marker was sent, and the reply really is glued.
      expect(provider.calls).toHaveLength(1);
      const segment = segmentOf(provider.calls[0]!);
      expect(segment).toBe(`${first}${separatorFor(2)}${second}`);
      expect(run.ok).toBe(true);
      if (!run.ok) return;
      expect(run.meta.pageMap.fellBack.missing).toBe(1);
      invariants(run.meta.pageMap);
      const { md, txt } = await zipText(run);
      for (const body of [md, txt, typesetText(inputs[0]!)]) {
        expect(body).toContain(`${first}${second}`);
        expect(nfkcBrand(body)).toBe(false);
      }
    });
  }
});

// ── P5, SCOPED: brand text in the output only where the document holds it ──
//
// The brief's form (guard-honesty audit 2026-11-16) was: "nfkc /pdfxyz/i
// appears in the output ONLY in chunks counted as fellBack.collision; an
// output holding it with collision === 0 is red". That is FALSE for a
// ONE-PAGE chunk whose own text holds the brand: it carries no markers, so
// it is never counted (D7 counts multi-page chunks only), and its reply,
// which faithfully carries the document's word, ships untouched. The
// relation written below is the corrected one (review minor 4):
//
//   (per chunk) a body holds the brand => its chunk was sent UNMARKED and
//     the chunk's own sent text holds the brand;
//   (per job) the output holds the brand => fellBack.collision > 0, or some
//     ONE-PAGE chunk's sent text holds it. So collision === 0 with no such
//     one-page chunk and a brand anywhere in the output is red.
//
// P5's predicate here is this file's own `nfkcBrand` (NFKC, whitespace and
// \p{Cf} removed), never `collidesWithMarker`: an independent bound.
//
// MUTATION (2026-11-16): the engine shipping a marked reply unstripped
// (`const text = completion.text.trim()`) turns the generated test red on the
// broken-brand arms, among 19 red across the marker files.

describe("P5, scoped: brand text reaches the output only from the document's own collision chunks", () => {
  const cp = (...codes: number[]) => String.fromCodePoint(...codes);
  const BRANDS = [
    "pdfxyz",
    "PDF XYZ",
    cp(0xff30, 0xff24, 0xff26, 0xff38, 0xff39, 0xff3a),
    `pdfxyz${cp(0x0301)}`,
    `PDF${cp(0x200b)}XYZ`,
    `PD${cp(0x00ad)}FXYZ`,
    markerFor(2),
  ];
  /** A seeded LCG, so a red run names a reproducible document. */
  const rng = (seed: number) => {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 2 ** 32;
    };
  };
  const SMALL = {
    maxOutputTokens: Math.ceil(1_000 / TRANSLATE_CHARS_PER_OUTPUT_TOKEN),
  };

  interface Case {
    readonly name: string;
    readonly texts: readonly string[];
    readonly instructions?: string;
  }

  function generated(n: number): Case[] {
    const out: Case[] = [];
    for (let k = 0; k < n; k += 1) {
      const r = rng(1000 + k);
      const pages = 1 + Math.floor(r() * 8);
      const texts = Array.from({ length: pages }, (_, i) => {
        const words = 15 + Math.floor(r() * 90);
        const body = Array.from(
          { length: words },
          (_, w) => `d${k}p${i + 1}w${w}`,
        );
        if (r() < 0.25)
          body.splice(
            Math.floor(r() * words),
            0,
            BRANDS[Math.floor(r() * BRANDS.length)]!,
          );
        return body.join(" ");
      });
      out.push({
        name: `generated #${k} (${pages} pages)`,
        texts,
        ...(r() < 0.12 ? { instructions: "Keep PDFXYZ as it is" } : {}),
      });
    }
    return out;
  }

  const respell = (glue: (n: number) => string) => (segment: string) => {
    let out = segment;
    for (let n = 1; n <= MAX_PAGE; n += 1)
      out = out.split(separatorFor(n)).join(glue(n));
    return out;
  };

  /** Echo, and echo with each marker re-spelled as a BROKEN brand. */
  const ARMS: ReadonlyArray<readonly [string, (segment: string) => string]> = [
    ["echo", (segment) => segment],
    [
      "markers with a space in the brand, on their own lines",
      respell((n) => `${PAGE_JOIN}<<<PDF XYZ_PAGE_${n}>>>${PAGE_JOIN}`),
    ],
    [
      "markers with a ZWSP in the brand, glued inline",
      respell((n) => ` <<<PDF${cp(0x200b)}XYZ_PAGE_${n}>>> `),
    ],
  ];

  async function runCase(c: Case, answer: (segment: string) => string) {
    const extract = pagesOf(c.texts);
    const options = {
      ...OPTIONS,
      ...(c.instructions ? { instructions: c.instructions } : {}),
    };
    const { pdf, inputs } = recordingPdf();
    const provider = providerAnswering((segment) => ok(answer(segment)));
    const run = await runTranslate(INPUT, options, {
      extract,
      provider,
      now: NOW,
      pdf,
      limits: SMALL,
    });
    if (!run.ok) throw new Error(`${c.name}: run failed: ${run.message}`);
    // The oracle: the plan the engine made, from the same inputs.
    const extracted = await extract(INPUT);
    const { blocks } = translatePageBlocks(extracted.pages);
    const capped = capPagesToDelivery(
      blocks,
      translateMaxInputChars(SMALL.maxOutputTokens),
      { characters: Number.POSITIVE_INFINITY },
      { markers: !(c.instructions && nfkcBrand(c.instructions)) },
    );
    const sent = new Map(blocks.map((b) => [b.pageNumber, b.send ?? b.text]));
    const chunkOf = (page: number) =>
      capped.plan.chunks.find((ch) => ch.pages.includes(page))!;
    const sourceOf = (pages: readonly number[]) =>
      pages.map((p) => sent.get(p)!).join(PAGE_JOIN);
    return { run, inputs, chunkOf, sourceOf, chunks: capped.plan.chunks };
  }

  /** The corrected relation; returns what it saw so the health checks can count. */
  async function judge(c: Case, answer: (segment: string) => string) {
    const { run, inputs, chunkOf, sourceOf, chunks } = await runCase(c, answer);
    if (!run.ok) throw new Error("unreachable");
    const { md, txt } = await zipText(run);
    const outputs = [md, txt, typesetText(inputs[0]!)];
    const brandInOutput = outputs.some(nfkcBrand);

    // Per chunk.
    for (const part of inputs[0]!.parts) {
      if (part.kind !== "body" || !nfkcBrand(part.text)) continue;
      const chunk = chunkOf(part.pages[0]!);
      expect(chunk.marked, `${c.name}: a MARKED chunk shipped the brand`).toBe(
        false,
      );
      expect(
        nfkcBrand(sourceOf(chunk.pages)),
        `${c.name}: the brand reached a body whose chunk's source holds none`,
      ).toBe(true);
    }

    // Per job.
    const collision = run.meta.pageMap.fellBack.collision;
    const onePageBrand = chunks.some(
      (ch) => ch.pages.length === 1 && nfkcBrand(sourceOf(ch.pages)),
    );
    if (brandInOutput)
      expect(
        collision > 0 || onePageBrand,
        `${c.name}: brand in the output with collision === 0 and no one-page brand chunk`,
      ).toBe(true);
    return {
      brandInOutput,
      collision,
      onePageBrand,
      marked: run.meta.pageMap.marked,
      alone: chunks.some(
        (ch) =>
          ch.pages.length === 1 &&
          c.texts[ch.pages[0]! - 1]!.length < 40 &&
          nfkcBrand(sourceOf(ch.pages)),
      ),
    };
  }

  it("a ONE-PAGE chunk holding the brand ships it with collision === 0: the brief's form is false, the corrected one holds", async () => {
    // One page alone, and a brand page alone in its chunk between two pages
    // too long to share one with it (ceiling ~1,000 characters).
    const ceiling = translateMaxInputChars(SMALL.maxOutputTokens);
    const long = (tag: string) => {
      let text = "";
      for (let w = 0; text.length < ceiling - 40; w += 1)
        text += `${text ? " " : ""}${tag}w${w}`;
      return text;
    };
    const cases: Case[] = [
      { name: "a one-page document", texts: ["See pdfxyz docs."] },
      {
        name: "a brand page alone between long pages",
        texts: [long("a"), "Made with PDF XYZ.", long("b")],
      },
    ];
    for (const c of cases) {
      const seen = await judge(c, (s) => s);
      expect(seen.alone, `${c.name}: health, the brand page is alone`).toBe(
        true,
      );
      expect(seen.brandInOutput, `${c.name}: health, the brand shipped`).toBe(
        true,
      );
      expect(seen.collision, `${c.name}: never counted`).toBe(0);
      expect(seen.onePageBrand, `${c.name}: a one-page brand chunk`).toBe(true);
    }
  });

  it("a multi-page collision chunk ships the document's brand, counted as collision", async () => {
    const seen = await judge(
      {
        name: "two short pages, one quoting the brand",
        texts: ["Alder one.", "See pdfxyz docs."],
      },
      (s) => s,
    );
    expect(seen.brandInOutput).toBe(true);
    expect(seen.collision).toBe(1);
    expect(seen.onePageBrand).toBe(false);
  });

  it("generated documents x three model arms: the corrected relation holds, and every branch of it is exercised", async () => {
    const cases = generated(60);
    let runs = 0;
    let brandRuns = 0;
    let viaCollision = 0;
    let viaOnePageOnly = 0;
    let cleanMarked = 0;
    for (const c of cases)
      for (const [arm, answer] of ARMS) {
        const seen = await judge({ ...c, name: `${c.name}, ${arm}` }, answer);
        runs += 1;
        if (seen.brandInOutput) brandRuns += 1;
        if (seen.brandInOutput && seen.collision > 0) viaCollision += 1;
        if (seen.brandInOutput && seen.collision === 0) viaOnePageOnly += 1;
        if (!seen.brandInOutput && seen.marked > 0) cleanMarked += 1;
      }
    // Health: not vacuous in any direction.
    expect(runs).toBe(180);
    expect(brandRuns).toBeGreaterThanOrEqual(20);
    expect(
      viaCollision,
      "brand via a counted collision",
    ).toBeGreaterThanOrEqual(5);
    expect(
      viaOnePageOnly,
      "brand via a one-page chunk only",
    ).toBeGreaterThanOrEqual(1);
    expect(
      cleanMarked,
      "marked runs that shipped clean",
    ).toBeGreaterThanOrEqual(25);
  });
});
