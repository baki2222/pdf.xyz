// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  ageBucket,
  buildHeartbeat,
  classifyLiveness,
  coarseRelease,
  disabledLiveness,
  freshWindowMsFor,
  parseHeartbeat,
  serializeHeartbeat,
  ttlSecondsFor,
} from "./schema";
import {
  WORKER_HEARTBEAT_SCHEMA_VERSION,
  type HeartbeatCapabilities,
} from "./types";
import { emptyCapabilities } from "./factory";

const CAPS: HeartbeatCapabilities = {
  deepCompression: true,
  ocr: false,
  ocrLanguages: [],
  malwareScan: true,
  atomicQueue: true,
  chunkedTranslate: true,
  deliveryCap: true,
  aiReadCap: true,
  pptxPresentationChain: true,
  pptxPictures: true,
  docxPictures: true,
  docxRunStyles: true,
  docxTables: true,
  docxTypefaces: true,
  docxTableWraps: true,
  translateOcr: true,
  htmlZip: true,
  chatRetrieval: true,
  summarizePages: true,
  translatePdfLanguages: [],
  translateReadingOrder: true,
  translatePageMap: true,
  translatePageRange: true,
  csvImportOptions: true,
  ocrOwnerPassword: true,
  requestSignatureLabels: true,
  pdfaUnicodeDocInfo: true,
  docxTextTables: true,
  docxTextTablesLoose: true,
  docxParagraphLayout: true,
  docxReadingOrder: true,
  docxDrawnTables: true,
  docxRightToLeft: true,
  pptxRightToLeft: true,
  excelRightToLeft: true,
  tablesRightToLeft: true,
  indicWords: true,
  isolatedReading: true,
  isolatedEditing: true,
  lettersKept: true,
  picturesKept: true,
  ocrUnevenLight: true,
  epubAnchorLinks: true,
  pptExportOptions: true,
  pdfOpenPassword: true,
  ocrClean: true,
  wordExportOptions: true,
  pptShowAndTemplateInputs: true,
  translateZipPageHeadings: true,
  pptxCommonSlideSize: true,
  pptxParagraphsAndLinks: true,
  pptxNativeShapes: true,
  sheetPageSetupAnyFormat: true,
  htmlAdBlock: true,
  protectLowPrint: true,
  htmlPrintWait: true,
  bankStatement: true,
  pdfToSvg: true,
  svgToPdf: true,
};

describe("coarseRelease", () => {
  it("keeps only major.minor and drops high-cardinality build ids", () => {
    expect(coarseRelease("1.2.3")).toBe("1.2");
    expect(coarseRelease("v2.10.0-rc.1")).toBe("2.10");
    expect(coarseRelease("0.0.0-canary.abc123")).toBe("0.0");
  });

  it("drops absent or unparseable versions rather than storing junk", () => {
    expect(coarseRelease(undefined)).toBeUndefined();
    expect(coarseRelease("")).toBeUndefined();
    expect(coarseRelease("nightly")).toBeUndefined();
    expect(coarseRelease("1")).toBeUndefined(); // no minor
    expect(coarseRelease("99999.1")).toBeUndefined(); // implausible major width
  });
});

describe("buildHeartbeat / serialize / parse", () => {
  it("assembles only the bounded schema fields", () => {
    const hb = buildHeartbeat({
      mode: "loop",
      capabilities: CAPS,
      release: "3.4.5",
      at: 1000,
    });
    expect(hb).toEqual({
      v: WORKER_HEARTBEAT_SCHEMA_VERSION,
      role: "secure-worker",
      release: "3.4",
      mode: "loop",
      capabilities: CAPS,
      at: 1000,
    });
  });

  it("coerces capability fields to strict booleans and ignores extras", () => {
    const hb = buildHeartbeat({
      mode: "drain",
      // A hostile/loose capabilities object: truthy non-booleans and an injected key.
      capabilities: {
        deepCompression: 1 as unknown as boolean,
        ocr: "yes" as unknown as boolean,
        malwareScan: true,
        atomicQueue: false,
        chunkedTranslate: true,
        deliveryCap: true,
        secretEndpoint: "https://evil.example.com",
      } as unknown as HeartbeatCapabilities,
      at: 5,
    });
    expect(hb.capabilities).toEqual({
      deepCompression: false, // only literal true is true
      ocr: false,
      ocrLanguages: [],
      malwareScan: true,
      atomicQueue: false,
      chunkedTranslate: true,
      deliveryCap: true,
      aiReadCap: false,
      pptxPresentationChain: false,
      pptxPictures: false,
      docxPictures: false,
      docxRunStyles: false,
      docxTables: false,
      docxTypefaces: false,
      docxTableWraps: false,
      translateOcr: false,
      htmlZip: false,
      chatRetrieval: false,
      summarizePages: false,
      translatePdfLanguages: [],
      translateReadingOrder: false,
      translatePageMap: false,
      translatePageRange: false,
      csvImportOptions: false,
      ocrOwnerPassword: false,
      requestSignatureLabels: false,
      pdfaUnicodeDocInfo: false,
      docxTextTables: false,
      docxTextTablesLoose: false,
      docxParagraphLayout: false,
      docxReadingOrder: false,
      docxDrawnTables: false,
      docxRightToLeft: false,
      pptxRightToLeft: false,
      excelRightToLeft: false,
      tablesRightToLeft: false,
      indicWords: false,
      isolatedReading: false,
      isolatedEditing: false,
      lettersKept: false,
      picturesKept: false,
      ocrUnevenLight: false,
      epubAnchorLinks: false,
      pptExportOptions: false,
      pdfOpenPassword: false,
      ocrClean: false,
      wordExportOptions: false,
      pptShowAndTemplateInputs: false,
      translateZipPageHeadings: false,
      pptxCommonSlideSize: false,
      pptxParagraphsAndLinks: false,
      pptxNativeShapes: false,
      sheetPageSetupAnyFormat: false,
      htmlAdBlock: false,
      protectLowPrint: false,
      htmlPrintWait: false,
      bankStatement: false,
      pdfToSvg: false,
      svgToPdf: false,
    });
    expect(JSON.stringify(hb)).not.toContain("evil.example.com");
    expect(JSON.stringify(hb)).not.toContain("secretEndpoint");
  });

  it("round-trips through serialize + parse", () => {
    const hb = buildHeartbeat({ mode: "once", capabilities: CAPS, at: 42 });
    const parsed = parseHeartbeat(serializeHeartbeat(hb));
    expect(parsed).toEqual(hb);
  });

  it("round-trips EVERY capability, with the key set derived from the type", () => {
    /**
     * `serializeHeartbeat` and `capabilitiesOf` are TWINS, written out field by
     * field in two places. A capability added to one and forgotten in the other
     * is dropped in flight, and the web tier then reads the default — which for
     * a boolean is `false`, so the worker looks LESS capable than it is and
     * nobody is alarmed by a capability going quiet.
     *
     * The test above cannot catch that in general. It compares one hand-built
     * fixture, so it only notices a dropped field when that fixture happens to
     * set the field to something other than its default. The next capability
     * whose fixture value is `false` would sail through.
     *
     * So the key set is DERIVED from `emptyCapabilities()` and every value is
     * flipped away from its default before the trip. A field the serializer
     * forgets comes back as the default, which is now the one value it must
     * not be.
     */
    const defaults = emptyCapabilities() as unknown as Record<string, unknown>;
    const keys = Object.keys(defaults);

    // BOUND THE CORPUS: an empty or collapsed key list would make the loop
    // below assert nothing and report the strongest possible pass.
    expect(
      keys.length,
      "the capability set is implausibly small — the corpus, not the code, is what failed",
    ).toBeGreaterThanOrEqual(7);

    // A list capability flips to a member of ITS OWN vocabulary: the parser
    // keeps only known codes, so an OCR pack named in the Translate list
    // would be dropped and read as a lost field. A list key with no sample
    // here throws, so the next one cannot be flipped to the wrong alphabet.
    const LIST_SAMPLES: Record<string, string[]> = {
      ocrLanguages: ["eng"],
      translatePdfLanguages: ["bn"],
    };
    const flipped = Object.fromEntries(
      keys.map((key) => {
        if (!Array.isArray(defaults[key])) return [key, !defaults[key]];
        const sample = LIST_SAMPLES[key];
        if (!sample) throw new Error(`no list sample for ${key}`);
        return [key, sample];
      }),
    ) as unknown as HeartbeatCapabilities;

    const trip = parseHeartbeat(
      serializeHeartbeat(
        buildHeartbeat({ mode: "once", capabilities: flipped, at: 42 }),
      ),
    );
    expect(trip, "the heartbeat did not parse at all").not.toBeNull();

    const got = trip!.capabilities as unknown as Record<string, unknown>;
    for (const key of keys) {
      expect(
        got[key],
        `capabilities.${key} did not survive serialize → parse. One of the two ` +
          "twins does not name it, so a worker publishing it is read as not " +
          "having it — and a capability that goes quiet raises no alarm.",
      ).toEqual((flipped as unknown as Record<string, unknown>)[key]);
    }
  });

  it("rejects records that fail the bounded schema", () => {
    expect(parseHeartbeat("not json")).toBeNull();
    expect(parseHeartbeat(null)).toBeNull();
    expect(parseHeartbeat(42)).toBeNull();
    expect(parseHeartbeat([1, 2, 3])).toBeNull();
    expect(
      parseHeartbeat({ v: 999, role: "secure-worker", mode: "loop", at: 1 }),
    ).toBeNull();
    expect(
      parseHeartbeat({ v: 1, role: "attacker", mode: "loop", at: 1 }),
    ).toBeNull();
    expect(
      parseHeartbeat({ v: 1, role: "secure-worker", mode: "rm-rf", at: 1 }),
    ).toBeNull();
    expect(
      parseHeartbeat({ v: 1, role: "secure-worker", mode: "loop", at: "soon" }),
    ).toBeNull();
    expect(
      parseHeartbeat({
        v: 1,
        role: "secure-worker",
        mode: "loop",
        at: Infinity,
      }),
    ).toBeNull();
  });

  it("drops injected/hostile fields, surviving only the known bounded schema", () => {
    const hostile = {
      v: 1,
      role: "secure-worker",
      release: "1.2.3",
      mode: "loop",
      at: 1234,
      capabilities: {
        deepCompression: true,
        ocr: false,
        malwareScan: false,
        atomicQueue: true,
        chunkedTranslate: true,
        deliveryCap: true,
        aiReadCap: true,
      },
      // Everything below is injected and must not survive.
      host: "worker-07.internal.example.com",
      pid: 4242,
      containerId: "c0ffee",
      ip: "10.0.0.5",
      port: 6379,
      path: "/var/run/worker.sock",
      redisKey: "pdfxyz:job:secret",
      objectKey: "uploads/invoice.pdf",
      token: "REDIS_SECRET_TOKEN_VALUE",
      workerId: "instance-abcdef",
    };
    const parsed = parseHeartbeat(hostile);
    expect(parsed).toEqual({
      v: 1,
      role: "secure-worker",
      release: "1.2",
      mode: "loop",
      capabilities: {
        deepCompression: true,
        ocr: false,
        ocrLanguages: [],
        malwareScan: false,
        atomicQueue: true,
        chunkedTranslate: true,
        deliveryCap: true,
        aiReadCap: true,
        pptxPresentationChain: false,
        pptxPictures: false,
        docxPictures: false,
        docxRunStyles: false,
        docxTables: false,
        docxTypefaces: false,
        docxTableWraps: false,
        translateOcr: false,
        htmlZip: false,
        chatRetrieval: false,
        summarizePages: false,
        translatePdfLanguages: [],
        translateReadingOrder: false,
        translatePageMap: false,
        translatePageRange: false,
        csvImportOptions: false,
        ocrOwnerPassword: false,
        requestSignatureLabels: false,
        pdfaUnicodeDocInfo: false,
        docxTextTables: false,
        docxTextTablesLoose: false,
        docxParagraphLayout: false,
        docxReadingOrder: false,
        docxDrawnTables: false,
        docxRightToLeft: false,
        pptxRightToLeft: false,
        excelRightToLeft: false,
        tablesRightToLeft: false,
        indicWords: false,
        isolatedReading: false,
        isolatedEditing: false,
        lettersKept: false,
        picturesKept: false,
        ocrUnevenLight: false,
        epubAnchorLinks: false,
        pptExportOptions: false,
        pdfOpenPassword: false,
        ocrClean: false,
        wordExportOptions: false,
        pptShowAndTemplateInputs: false,
        translateZipPageHeadings: false,
        pptxCommonSlideSize: false,
        pptxParagraphsAndLinks: false,
        pptxNativeShapes: false,
        sheetPageSetupAnyFormat: false,
        htmlAdBlock: false,
        protectLowPrint: false,
        htmlPrintWait: false,
        bankStatement: false,
        pdfToSvg: false,
        svgToPdf: false,
      },
      at: 1234,
    });
    const json = JSON.stringify(parsed);
    for (const forbidden of [
      "worker-07",
      "internal.example.com",
      "4242",
      "c0ffee",
      "10.0.0.5",
      "6379",
      "/var/run",
      "pdfxyz:job",
      "invoice.pdf",
      "REDIS_SECRET_TOKEN_VALUE",
      "instance-abcdef",
    ]) {
      expect(json).not.toContain(forbidden);
    }
  });
});

describe("a capability nobody has an answer for", () => {
  const wire = (over: object) =>
    JSON.stringify({
      ...JSON.parse(
        serializeHeartbeat(
          buildHeartbeat({
            mode: "loop",
            capabilities: { ...emptyCapabilities(), ocr: true, htmlZip: true },
            at: 1,
          }),
        ),
      ),
      ...over,
    });

  it.each(["pending", "failed"])(
    "%s: its value is dropped, whoever sent one, and the others stay",
    (list) => {
      const read = parseHeartbeat(wire({ [list]: ["htmlZip", "nonsense"] }));
      expect(read).toMatchObject({ [list]: ["htmlZip"] });
      expect(read?.capabilities).toMatchObject({ ocr: true, htmlZip: false });
      expect(
        Object.keys(JSON.parse(serializeHeartbeat(read!)).capabilities),
      ).not.toContain("htmlZip");
    },
  );

  it("says nothing when there is none, as an older image does", () => {
    const read = parseHeartbeat(wire({ pending: [], failed: "all" }));
    expect(read).not.toHaveProperty("pending");
    expect(read).not.toHaveProperty("failed");
    expect(read?.capabilities.htmlZip).toBe(true);
  });
});

describe("ageBucket", () => {
  it("maps ages to coarse buckets", () => {
    expect(ageBucket(0)).toBe("under-30s");
    expect(ageBucket(29_999)).toBe("under-30s");
    expect(ageBucket(30_000)).toBe("under-2m");
    expect(ageBucket(119_999)).toBe("under-2m");
    expect(ageBucket(120_000)).toBe("under-10m");
    expect(ageBucket(599_999)).toBe("under-10m");
    expect(ageBucket(600_000)).toBe("over-10m");
    expect(ageBucket(9_999_999)).toBe("over-10m");
  });
});

describe("window derivations", () => {
  it("keeps the TTL strictly beyond the fresh window so a 'stale' band exists", () => {
    for (const interval of [5, 15, 60, 300]) {
      const freshMs = freshWindowMsFor(interval);
      const ttlMs = ttlSecondsFor(interval) * 1000;
      expect(ttlMs).toBeGreaterThan(freshMs);
    }
  });
});

describe("classifyLiveness", () => {
  const freshWindowMs = freshWindowMsFor(10); // 30s

  it("classifies a missing record as unknown (never fabricated observed)", () => {
    const live = classifyLiveness(null, {
      now: 1_000_000,
      freshWindowMs,
      source: "queue-broker",
    });
    expect(live).toMatchObject({
      state: "unknown",
      observed: false,
      source: "queue-broker",
      lastSeen: null,
      mode: null,
      capabilities: null,
    });
  });

  it("classifies a recent record as observed with a coarse bucket + passthrough fields", () => {
    const at = 1_000_000;
    const record = buildHeartbeat({ mode: "loop", capabilities: CAPS, at });
    const live = classifyLiveness(record, {
      now: at + 5_000,
      freshWindowMs,
      source: "queue-broker",
    });
    expect(live.state).toBe("observed");
    expect(live.observed).toBe(true);
    expect(live.lastSeen).toBe("under-30s");
    expect(live.mode).toBe("loop");
    expect(live.capabilities).toEqual(CAPS);
  });

  it("treats age exactly at the fresh window as observed, and just beyond as stale", () => {
    const at = 2_000_000;
    const record = buildHeartbeat({ mode: "drain", capabilities: CAPS, at });
    expect(
      classifyLiveness(record, {
        now: at + freshWindowMs,
        freshWindowMs,
        source: "queue-broker",
      }).state,
    ).toBe("observed");
    const stale = classifyLiveness(record, {
      now: at + freshWindowMs + 1,
      freshWindowMs,
      source: "queue-broker",
    });
    expect(stale.state).toBe("stale");
    expect(stale.observed).toBe(false);
    expect(stale.lastSeen).toBe("under-2m");
  });

  it("clamps a reader clock that lags the writer, staying conservative", () => {
    const at = 5_000_000;
    const record = buildHeartbeat({ mode: "loop", capabilities: CAPS, at });
    // now < at (skew): age clamps to 0 → observed, never a negative/garbage bucket.
    const live = classifyLiveness(record, {
      now: at - 10_000,
      freshWindowMs,
      source: "queue-broker",
    });
    expect(live.state).toBe("observed");
    expect(live.lastSeen).toBe("under-30s");
  });
});

describe("disabledLiveness", () => {
  it("is a neutral, non-observed default", () => {
    expect(disabledLiveness()).toMatchObject({
      state: "disabled",
      observed: false,
      source: "none",
      lastSeen: null,
      mode: null,
      capabilities: null,
    });
    expect(disabledLiveness("queue-broker").source).toBe("queue-broker");
  });
});

describe("translatePdfLanguages — bounded like ocrLanguages (2026-11-15)", () => {
  const base = JSON.parse(
    serializeHeartbeat(
      buildHeartbeat({ mode: "once", capabilities: CAPS, at: 9 }),
    ),
  ) as Record<string, unknown>;

  it("keeps only Translate's own codes, deduplicated, in its order", () => {
    const parsed = parseHeartbeat({
      ...base,
      capabilities: {
        translatePdfLanguages: ["es", "bn", "es", "klingon", 7, "<b>", "ar"],
      },
    });
    expect(parsed?.capabilities.translatePdfLanguages).toEqual([
      "es",
      "ar",
      "bn",
    ]);
  });

  it("an older image that publishes no key reads as []", () => {
    const parsed = parseHeartbeat({ ...base, capabilities: {} });
    expect(parsed?.capabilities.translatePdfLanguages).toEqual([]);
  });

  it("reaches the serialised wire, not only the serialiser's input", () => {
    const hb = buildHeartbeat({
      mode: "once",
      capabilities: { ...CAPS, translatePdfLanguages: ["bn", "es"] },
      at: 1,
    });
    const wire = JSON.parse(serializeHeartbeat(hb)) as {
      capabilities: Record<string, unknown>;
    };
    expect(wire.capabilities.translatePdfLanguages).toEqual(["es", "bn"]);
  });
});

describe("translateReadingOrder — deploy skew (2026-11-16)", () => {
  it("a heartbeat serialised WITHOUT the key (an older image) parses as false and does not throw", () => {
    const wire = JSON.parse(
      serializeHeartbeat(
        buildHeartbeat({
          mode: "once",
          capabilities: { ...CAPS, translateReadingOrder: true },
          at: 9,
        }),
      ),
    ) as { capabilities: Record<string, unknown> };
    // Positive control: the key IS on the wire when the image publishes it.
    expect(wire.capabilities.translateReadingOrder).toBe(true);
    delete wire.capabilities.translateReadingOrder;
    expect("translateReadingOrder" in wire.capabilities).toBe(false);
    const parsed = parseHeartbeat(wire);
    expect(parsed).not.toBeNull();
    expect(parsed?.capabilities.translateReadingOrder).toBe(false);
  });

  it("a malformed value is false, never truthy", () => {
    const wire = JSON.parse(
      serializeHeartbeat(
        buildHeartbeat({ mode: "once", capabilities: CAPS, at: 9 }),
      ),
    ) as { capabilities: Record<string, unknown> };
    for (const bad of ["true", 1, {}, null]) {
      const parsed = parseHeartbeat({
        ...wire,
        capabilities: { ...wire.capabilities, translateReadingOrder: bad },
      });
      expect(parsed?.capabilities.translateReadingOrder).toBe(false);
    }
  });
});

describe("translatePageMap — deploy skew (2026-11-16, audit #29 slice 4)", () => {
  it("NEW web + OLD worker: a heartbeat serialised WITHOUT the key parses as false and does not throw", () => {
    const wire = JSON.parse(
      serializeHeartbeat(
        buildHeartbeat({
          mode: "once",
          capabilities: { ...CAPS, translatePageMap: true },
          at: 9,
        }),
      ),
    ) as { capabilities: Record<string, unknown> };
    // Positive control: the key IS on the wire when the image publishes it.
    expect(wire.capabilities.translatePageMap).toBe(true);
    delete wire.capabilities.translatePageMap;
    expect("translatePageMap" in wire.capabilities).toBe(false);
    const parsed = parseHeartbeat(wire);
    expect(parsed).not.toBeNull();
    expect(parsed?.capabilities.translatePageMap).toBe(false);
  });

  it("OLD web + NEW worker: a capability key this parser does not know is dropped, and the heartbeat still parses", () => {
    // The old web's view of `translatePageMap` is a key its schema never
    // heard of. Planted here as a FABRICATED key the current schema does not
    // know, so this stays the rollback path's test after the real key lands.
    const fabricated = "translateSomethingNotYetShipped";
    expect(fabricated in emptyCapabilities()).toBe(false);
    const wire = JSON.parse(
      serializeHeartbeat(
        buildHeartbeat({ mode: "once", capabilities: CAPS, at: 9 }),
      ),
    ) as { capabilities: Record<string, unknown> };
    const parsed = parseHeartbeat({
      ...wire,
      capabilities: { ...wire.capabilities, [fabricated]: true },
    });
    expect(parsed).not.toBeNull();
    expect(fabricated in parsed!.capabilities).toBe(false);
    // Every known key still parses as it was sent.
    expect(parsed!.capabilities.translateReadingOrder).toBe(
      CAPS.translateReadingOrder,
    );
    expect(parsed!.capabilities.translatePageMap).toBe(CAPS.translatePageMap);
  });

  it("a malformed value is false, never truthy", () => {
    const wire = JSON.parse(
      serializeHeartbeat(
        buildHeartbeat({ mode: "once", capabilities: CAPS, at: 9 }),
      ),
    ) as { capabilities: Record<string, unknown> };
    for (const bad of ["true", 1, {}, null]) {
      const parsed = parseHeartbeat({
        ...wire,
        capabilities: { ...wire.capabilities, translatePageMap: bad },
      });
      expect(parsed?.capabilities.translatePageMap).toBe(false);
    }
  });
});
