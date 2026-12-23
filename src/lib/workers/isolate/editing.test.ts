// @vitest-environment node
// @native-canvas
/**
 * The tools that read a PDF to CHANGE it, each read in a process of its own:
 *
 *  - an ordinary file gives the object for object same PDF it gives here;
 *  - a refusal reaches the visitor as the same words and the same kind;
 *  - a read that passes a limit is that job's final failure, in its own
 *    words, and one that crashed is retried;
 *  - a password never crosses to the child.
 *
 * The daemon loop around them is `isolation.chain.test.ts`'s.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { epub2Book } from "@/tests/epub-fixtures";
import { PdfEngineError } from "@/lib/pdf/engine";
import {
  quarterlyTablePdf,
  rc4EncryptedPdf,
  twoColumnReportPdf,
} from "@/tests/pdf-office-fixtures";
import { gsLikePdfA } from "@/tests/pdfa-xmp-fixtures";
import {
  RESTRICTED_FIXTURES,
  readRestrictedFixture,
} from "@/tests/restricted-pdf-fixtures";
import { runCompression, type CompressionDeps } from "../compression/engine";
import { joinChapters, runEpubToPdf } from "../epub/engine";
import { checkOwnerPassword, readEncryption } from "../ocr-owner-password";
import { readBothDocInfos } from "../pdf-archive/docinfo";
import { rewriteDocInfo } from "../pdf-archive/docinfo-xmp";
import { runPdfToPdfA } from "../pdf-archive/engine";
import { inspectPdfAMarkers } from "../pdf-archive/pdfa-markers";
import { compressionJobError } from "../processor/compression";
import { runSignatureRequest } from "../request-signatures/engine";
import { signatureRequestDeps } from "../request-signatures/native";
import { stampTranslation } from "../translate/pdf-render";
import {
  isolatedCompressionDeps,
  isolatedEpubRenderDeps,
  isolatedGhostscriptSeams,
  isolatedOcrSeams,
  isolatedPdfAInspector,
  isolatedSignatureRequestDeps,
  isolatedTranslateSeams,
} from "./deps";
import { encryptionFromWire, encryptionToWire } from "./encryption-wire";
import { isolatedEditingProblem } from "./editing-capability";
import { startIsolation, stopIsolation } from "./runner";
import { comparablePdf } from "./same-answers";
import { ReaderCrashedError, ReadStoppedError } from "./stopped";

const env = process.env;
const ENTRY = path.resolve(__dirname, "../../../tests/isolate/bad.child.ts");
const LEVEL = { part: "2", conformance: "B" };
const request = (label = "Sign") =>
  ({
    signers: [{ name: "A", email: "a@example.com" }],
    fields: [
      {
        signer: 0,
        type: "signature",
        page: 1,
        x: 0.1,
        y: 0.1,
        width: 0.3,
        height: 0.1,
        label,
        required: true,
      },
    ],
    routing: "sequential",
    deliver: false,
  }) as never;

/** A form with a filled field, and a page turned on its side. */
async function formPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  const page = doc.addPage([400, 600]);
  page.setRotation({ type: "degrees", angle: 90 } as never);
  page.drawText("Agreement", { x: 40, y: 500, font });
  const field = doc.getForm().createTextField("Signer1-Text-1");
  field.setText("already here");
  field.addToPage(page, { x: 40, y: 400, width: 200, height: 20 });
  doc.setTitle("Annual report (2025)");
  doc.setAuthor("José Müller");
  return doc.save();
}

const FILES: Record<string, () => Promise<Uint8Array>> = {
  "a table": quarterlyTablePdf,
  "a report in columns": twoColumnReportPdf,
  "a filled form": formPdf,
  "an encrypted file": async () =>
    rc4EncryptedPdf({ userPassword: "open", ownerPassword: "owner" }),
  "a file that is not a PDF": async () =>
    new TextEncoder().encode("%PDF-1.7 and nothing more"),
};

/** An engine's run with its PDF opened into its objects. */
async function told(run: { ok: boolean; output?: Uint8Array }) {
  const { output, ...rest } = run as { output?: Uint8Array; meta?: object };
  // The size moves with the digits of a date and a random name.
  const { meta, ...others } = rest as { meta?: Record<string, unknown> };
  const { outputBytes, savedBytes, savedRatio, ...kept } = meta ?? {};
  void [outputBytes, savedBytes, savedRatio];
  return {
    ...others,
    meta: kept,
    ...(output ? { pdf: await comparablePdf(output) } : {}),
  };
}

const failure = (work: Promise<unknown>) =>
  work.then(
    () => null,
    (error: Error) => ({ name: error.name, message: error.message }),
  );

// Spares, as the daemon keeps them: most of a small read is a child's start.
beforeAll(async () => {
  expect(await startIsolation({ keepSpare: true })).toBe(true);
}, 60_000);
afterAll(() => stopIsolation());

describe("the same answer in a process of its own", () => {
  const compress = isolatedCompressionDeps(env);
  const plain: CompressionDeps = { tools: compress.tools };
  const signing = isolatedSignatureRequestDeps(env);
  const here = signatureRequestDeps();

  for (const [name, make] of Object.entries(FILES)) {
    it(`Compress PDF, Lossless: ${name}`, async () => {
      const bytes = await make();
      const lossless = { profile: "lossless", targetDpi: 150 } as const;
      expect(
        await told(await runCompression(bytes, lossless, compress)),
      ).toEqual(await told(await runCompression(bytes, lossless, plain)));
    }, 60_000);

    it(`Compress PDF, the checks of a deep run: ${name}`, async () => {
      const bytes = await make();
      // Ghostscript's part: a smaller copy, then a larger one.
      for (const produced of [bytes.slice(), new Uint8Array(8 * 1024)]) {
        const native = {
          tools: { ...compress.tools, ghostscript: true },
          native: async () => produced,
          validate: () => true,
        };
        for (const grayscale of [false, true]) {
          const options = {
            profile: "deep",
            targetDpi: 150,
            grayscale,
          } as const;
          expect(
            await runCompression(bytes, options, { ...compress, ...native }),
          ).toEqual(await runCompression(bytes, options, native));
        }
      }
    }, 60_000);

    it(`Request Signatures: ${name}`, async () => {
      const bytes = await make();
      expect(await signing.inspect!(bytes).catch((e) => e.message)).toEqual(
        await here.inspect!(bytes).catch((e) => e.message),
      );
      const fields = [
        {
          name: "Signer1-Text-2",
          page: 1,
          x: 20,
          y: 30,
          width: 120,
          height: 24,
          label: "স্বাক্ষর",
        },
      ];
      const [a, b] = await Promise.all(
        [signing, here].map(async (deps) => {
          try {
            return await comparablePdf(await deps.place!(bytes, fields));
          } catch (error) {
            // An encrypted file's error is a kind of PdfEngineError here; only the
            // sentence and that kind are read by the engine.
            return {
              refusal: error instanceof PdfEngineError,
              message: (error as Error).message,
            };
          }
        }),
      );
      expect(a).toEqual(b);
    }, 60_000);

    it(`PDF to PDF/A's reads: ${name}`, async () => {
      const bytes = await make();
      const seams = isolatedGhostscriptSeams(env);
      expect(await seams.readDocInfo(bytes)).toEqual(
        await readBothDocInfos(bytes),
      );
      expect(await isolatedPdfAInspector(env)(bytes, LEVEL)).toEqual(
        await inspectPdfAMarkers(bytes, LEVEL),
      );
    }, 60_000);
  }

  it("health: the files are delivered, not all refused", async () => {
    const run = await runCompression(
      await formPdf(),
      { profile: "lossless", targetDpi: 150 },
      compress,
    );
    expect(run.ok).toBe(true);
    if (run.ok)
      expect(
        Object.keys(await comparablePdf(run.output)).length,
      ).toBeGreaterThan(8);
    // And the comparison sees one changed word.
    const doc = await PDFDocument.load(await formPdf());
    doc.setTitle("Another title");
    expect(await comparablePdf(await doc.save())).not.toEqual(
      await comparablePdf(await formPdf()),
    );
  }, 60_000);

  it("PDF to PDF/A's rewrite, with what the result declares", async () => {
    const pdf = await gsLikePdfA();
    const { widened } = await readBothDocInfos(await formPdf());
    expect(widened).toEqual({
      Title: "Annual report (2025)",
      Author: "José Müller",
    });
    const apart = await isolatedGhostscriptSeams(env).rewriteDocInfo(
      pdf,
      widened,
      LEVEL,
    );
    const plainly = await rewriteDocInfo(pdf, widened);
    expect(await comparablePdf(apart.bytes)).toEqual(
      await comparablePdf(plainly),
    );
    expect(apart.markers).toEqual(await inspectPdfAMarkers(plainly, LEVEL));
    expect(apart.markers?.ok).toBe(true);
  }, 60_000);

  it("EPUB to PDF's join, and Translate's stamp", async () => {
    const parts = [await twoColumnReportPdf(), await quarterlyTablePdf()];
    const book = {
      title: "Ein Buch",
      language: "de",
      creator: "A. Author",
      subject: null,
      chapterPaths: ["OEBPS/1.xhtml", "OEBPS/2.xhtml"],
      toc: [
        {
          title: "Eins",
          chapter: 0,
          children: [{ title: "প্রথম", chapter: 1, children: [] }],
        },
      ],
    };
    const [a, b] = [
      await isolatedEpubRenderDeps(env).join!(book, parts),
      await joinChapters(book, parts),
    ];
    expect({ ...a, bytes: await comparablePdf(a.bytes) }).toEqual({
      ...b,
      bytes: await comparablePdf(b.bytes),
    });
    expect(a).toMatchObject({ pages: 2, bookmarks: 2 });

    const stamp = { title: "report.pdf", language: "bn", keep: [0x2f42] };
    const [c, d] = [
      await isolatedTranslateSeams(env).stamp(parts[0]!, stamp),
      await stampTranslation(parts[0]!, stamp),
    ];
    expect({ ...c, bytes: await comparablePdf(c.bytes) }).toEqual({
      ...d,
      bytes: await comparablePdf(d.bytes),
    });
  }, 60_000);

  it("the encryption of every restricted fixture, and its owner password", async () => {
    const { readEncryption: apart } = isolatedOcrSeams(env);
    const kinds = new Set<string>();
    for (const { file, owner } of RESTRICTED_FIXTURES) {
      const bytes = readRestrictedFixture(file);
      const read = await apart(bytes);
      expect(read, file).toEqual(await readEncryption(bytes));
      for (const typed of [owner, "not-the-owner"]) {
        const check = await checkOwnerPassword(bytes, typed, async () => read);
        expect(check).toEqual(
          await checkOwnerPassword(bytes, typed, readEncryption),
        );
        kinds.add(check.kind);
      }
    }
    expect([...kinds].sort()).toEqual(["owner", "wrong-password"]);
    expect(await apart(await quarterlyTablePdf())).toBeNull();
  }, 120_000);
});

describe("a refusal keeps its words and its code", () => {
  const signing = isolatedSignatureRequestDeps(env);

  it.each(["an encrypted file", "a file that is not a PDF"])(
    "Request Signatures on %s",
    async (name) => {
      const bytes = await FILES[name]!();
      const [a, b] = [
        await runSignatureRequest(bytes, request(), signing),
        await runSignatureRequest(bytes, request(), signatureRequestDeps()),
      ];
      expect(a).toEqual(b);
      expect(a).toMatchObject({ ok: false, kind: "invalid_request" });
    },
    60_000,
  );

  it("a field value the form's font cannot draw", async () => {
    const doc = await PDFDocument.load(await formPdf());
    const { PDFHexString, PDFName } = await import("pdf-lib");
    const field = doc.getForm().getTextField("Signer1-Text-1");
    field.acroField.dict.set(PDFName.of("V"), PDFHexString.fromText("বাংলা"));
    for (const widget of field.acroField.getWidgets())
      widget.dict.delete(PDFName.of("AP"));
    const bytes = await doc.save({ updateFieldAppearances: false });
    const [a, b] = [
      await runSignatureRequest(bytes, request(), signing),
      await runSignatureRequest(bytes, request(), signatureRequestDeps()),
    ];
    expect(b).toMatchObject({ ok: false, kind: "invalid_request" });
    expect(a).toEqual(b);
  }, 60_000);
});

describe("a read that has to be ended", () => {
  const says = (what: string) =>
    new TextEncoder().encode(`%PDF-1.7 JOB:${what}`);
  const slow = { entry: ENTRY, wallMs: 500 };
  const small = { entry: ENTRY, heapMb: 128 };
  const CASES = [
    ["spin", slow, "timeout", /too long/],
    ["heap", small, "out_of_memory", /more memory/],
  ] as const;

  it.each(CASES)(
    "Compress PDF: %s",
    async (what, seams, kind, words) => {
      const deps = isolatedCompressionDeps(env, seams);
      const lossless = await runCompression(
        says(what),
        { profile: "lossless", targetDpi: 150 },
        deps,
      );
      const deep = await runCompression(
        says("anything longer than what the engine gave back"),
        { profile: "deep", targetDpi: 150 },
        {
          ...deps,
          tools: { ...deps.tools, ghostscript: true },
          native: async () => says(what),
          validate: () => true,
        },
      );
      for (const run of [lossless, deep]) {
        expect(run).toMatchObject({ ok: false, kind });
        if (run.ok) continue;
        expect(run.message).toMatch(words);
        expect(compressionJobError(run)).toMatchObject({
          code: "unprocessable_entity",
          message: run.message,
          retryable: false,
        });
      }
    },
    60_000,
  );

  it.each(CASES)(
    "Request Signatures: %s",
    async (what, seams, kind, words) => {
      const deps = isolatedSignatureRequestDeps(env, seams);
      const run = await runSignatureRequest(says(what), request(), deps);
      expect(run).toMatchObject({ ok: false, kind });
      expect((run as { message: string }).message).toMatch(words);
      // The second read is ended the same way.
      const { inspect } = signatureRequestDeps();
      const placing = await runSignatureRequest(says(what), request(), {
        ...deps,
        inspect: async () => inspect!(await formPdf()),
      });
      expect(placing).toEqual(run);
    },
    60_000,
  );

  it.each(CASES)(
    "PDF to PDF/A: %s",
    async (what, seams, kind, words) => {
      const pdf = await gsLikePdfA();
      const run = await runPdfToPdfA(pdf, {
        ghostscript: {
          convertToPdfA: async () => ({ bytes: says(what), notes: [] }),
        },
        validate: () => true,
        inspectOutput: isolatedPdfAInspector(env, seams),
      });
      expect(run).toMatchObject({ ok: false, kind });
      expect((run as { message: string }).message).toMatch(words);
    },
    60_000,
  );

  it("a join, a stamp and an encryption too", async () => {
    const book = {
      title: null,
      language: null,
      creator: null,
      subject: null,
      chapterPaths: ["a"],
      toc: [],
    };
    const error = await isolatedEpubRenderDeps(env, slow).join!(book, [
      says("spin"),
    ]).catch((e) => e);
    expect(error).toBeInstanceOf(ReadStoppedError);
    const stamp = { title: "a", language: "en", keep: [] };
    expect(
      await isolatedTranslateSeams(env, small)
        .stamp(says("heap"), stamp)
        .catch((e) => e),
    ).toMatchObject({ at: "out_of_memory" });
    expect(
      await failure(isolatedOcrSeams(env, slow).readEncryption(says("spin"))),
    ).toMatchObject({ name: "OcrEngineRefusal" });
  }, 60_000);

  it("a crash is not the file's fault, so each is retried", async () => {
    const seams = { entry: ENTRY };
    const lossless = await runCompression(
      says("exit"),
      { profile: "lossless", targetDpi: 150 },
      isolatedCompressionDeps(env, seams),
    );
    expect(lossless).toMatchObject({ ok: false, kind: "failed" });
    if (!lossless.ok)
      expect(compressionJobError(lossless).retryable).toBe(true);
    expect(
      await runSignatureRequest(
        says("exit"),
        request(),
        isolatedSignatureRequestDeps(env, seams),
      ),
    ).toMatchObject({ ok: false, kind: "failed" });
    expect(
      await runPdfToPdfA(await gsLikePdfA(), {
        ghostscript: {
          convertToPdfA: async () => ({ bytes: says("exit"), notes: [] }),
        },
        validate: () => true,
        inspectOutput: isolatedPdfAInspector(env, seams),
      }),
    ).toMatchObject({ ok: false, kind: "failed", reason: "transient" });
  }, 60_000);

  it("a lost attempt ends the read and is nobody's failure", async () => {
    const stop = new AbortController();
    const run = runCompression(
      says("spin"),
      { profile: "lossless", targetDpi: 150 },
      isolatedCompressionDeps(env, { entry: ENTRY }),
      stop.signal,
    );
    setTimeout(() => stop.abort(), 200);
    await expect(run).rejects.toMatchObject({ name: "AttemptAbortedError" });
    await expect(
      runSignatureRequest(
        says("spin"),
        request(),
        isolatedSignatureRequestDeps(env, { entry: ENTRY }),
        stop.signal,
      ),
    ).rejects.toMatchObject({ name: "AttemptAbortedError" });
  }, 60_000);
});

describe("EPUB to PDF says which limit its join passed", () => {
  it.each(["timeout", "out_of_memory"] as const)("%s", async (at) => {
    const run = await runEpubToPdf(await epub2Book(), {
      chromium: {
        renderPackage: async (p: { documents: unknown[] }) =>
          p.documents.map(() => new Uint8Array(1)),
      } as never,
      join: () => Promise.reject(new ReadStoppedError(at)),
    });
    expect(run).toMatchObject({ ok: false, kind: "timeout" });
    expect((run as { message: string }).message).toMatch(
      at === "timeout" ? /too long to join/ : /more memory/,
    );
  });
});

describe("what crosses to the child", () => {
  it("no password: the wire has no field for one, and the daemon tries it", () => {
    const code = readFileSync(path.join(__dirname, "protocol.ts"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(code).toMatch(
      /task: "read-encryption"; args: Record<string, never>/,
    );
    expect(code).not.toMatch(/password["']?\s*:/i);
  });

  it("an encryption that is not one is not read", async () => {
    const params = (await readEncryption(
      readRestrictedFixture(RESTRICTED_FIXTURES[0]!.file),
    ))!;
    const wire = JSON.parse(JSON.stringify(encryptionToWire(params)));
    expect(encryptionFromWire(wire)).toEqual(params);
    for (const broken of [
      null,
      { ...wire, o: 5 },
      { ...wire, u: undefined },
      { ...wire, stream: "rot13" },
      { ...wire, p: "all" },
    ])
      expect(encryptionFromWire(broken)).toBeNull();
    expect(
      encryptionToWire({ ...params, o: new Uint8Array(65 * 1024) }),
    ).toBeNull();
  });

  it("a crash of the reader has a name of its own", () => {
    expect(new ReaderCrashedError()).not.toBeInstanceOf(ReadStoppedError);
  });
});

it("the start-up proof of these reads holds here", async () => {
  expect(await isolatedEditingProblem(env)).toBeNull();
}, 60_000);
