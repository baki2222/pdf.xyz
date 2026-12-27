/**
 * `pnpm worker:ocr-light-proof`: a page in uneven light through the built
 * worker image's REAL OCRmyPDF, wired as the daemon wires it. See
 * `src/lib/workers/ocr-light/light-proof.ts` for what it proves and why.
 *
 * Exit codes: 0 = proven; 1 = a check failed; 2 = an engine is not in this
 * image. Run by `.github/workflows/container.yml`; no secret, queue, store or
 * user document is touched.
 */
import {
  copyFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runThroughExecutorOrder } from "@/lib/workers/capability-chain";
import {
  isolatedOcrSeams,
  isolatedPdfOfficeExportDeps,
} from "@/lib/workers/isolate/deps";
import {
  samePageDrawn,
  unevenLightProblem,
} from "@/lib/workers/ocr-light/light-capability";
import {
  LIGHT_PROBE_HEIGHT,
  LIGHT_PROBE_WIDTH,
  lightProbePdf,
  lightProbePixels,
  lightProbePng,
  lightProbeShare,
  type LightProbeKind,
} from "@/lib/workers/ocr-light/light-probe";
import {
  runLightProof,
  type LightPicture,
  type LightPictureRun,
  type LightRun,
  type LightStep,
} from "@/lib/workers/ocr-light/light-proof";
import {
  EVEN_LIGHT_PLUGIN,
  nativeOcrDeps,
  resolveOnPath,
} from "@/lib/workers/ocr-native";
import { readDocxParagraphs } from "@/lib/workers/pdf-office-export/docx-text";
import { loadNodeCanvas } from "@/lib/workers/pdf-office-export/pdfjs-node";
import { createProcessorRegistry } from "@/lib/workers/processor";
import { pythonWithPillow, runLightChecks } from "@/tests/ocr-light/run-checks";

const PDF = "application/pdf";
// OCR is opt-in at run time (`PDFXYZ_OCR`); the image ships the engines, and
// this proof turns them on as the deployed worker's environment does.
const env = { ...process.env, PDFXYZ_OCR: "on" };

/** Our file with one thing broken in each: written once, removed at the end. */
const dir = mkdtempSync(path.join(tmpdir(), "pdfxyz-light-proof-"));
const NOT_LOADED = path.join(dir, "not_loaded.py");
const BREAKS = path.join(dir, "breaks.py");
writeFileSync(NOT_LOADED, "raise RuntimeError('this step does not load')\n");
copyFileSync(EVEN_LIGHT_PLUGIN, BREAKS);
{
  const at = '    if image.mode == "1":';
  const source = readFileSync(BREAKS, "utf8");
  if (source.split(at).length !== 2) throw new Error("cannot break the step");
  writeFileSync(
    BREAKS,
    source.replace(at, `    raise MemoryError("broken on purpose")\n${at}`),
  );
}

const STEP: Record<LightStep, string | null | undefined> = {
  ours: undefined,
  none: null,
  "does not load": NOT_LOADED,
  "breaks on a page": BREAKS,
};

const ocrDeps = (step: LightStep) =>
  nativeOcrDeps(env, {
    ...isolatedOcrSeams(env),
    ...(STEP[step] === undefined ? {} : { evenLight: STEP[step] }),
  });

const job = (page: Uint8Array) => ({
  bytes: page,
  filename: "page.pdf",
  contentType: PDF,
});

async function ocr(
  kind: LightProbeKind,
  step: LightStep,
  choices: Record<string, unknown> = {},
): Promise<LightRun> {
  const page = lightProbePdf(kind);
  const began = performance.now();
  const run = await runThroughExecutorOrder({
    tool: "ocr-pdf",
    input: job(page),
    options: { languages: ["eng"], outputMode: "both", ...choices },
    registry: createProcessorRegistry({ ocr: ocrDeps(step) }),
    env,
  });
  const ms = Math.round(performance.now() - began);
  const [pdf, txt] = run.stage === "delivered" ? run.result.artifacts : [];
  if (!pdf || !txt) {
    console.log(`  (${kind}, step ${step}: ${run.stage})`);
    return { share: null, text: "", samePage: false, ms };
  }
  const text = new TextDecoder().decode(txt.bytes);
  return {
    share: lightProbeShare(text),
    text,
    samePage: await samePageDrawn(page, pdf.bytes),
    ms,
  };
}

async function pictureFile(
  picture: LightPicture,
  kind: LightProbeKind,
): Promise<readonly [Uint8Array, string, string]> {
  const png = ["page.png", "image/png"] as const;
  switch (picture) {
    case "PNG":
      return [lightProbePng(kind), ...png];
    case "PNG that says no dpi":
      return [lightProbePng(kind, { dpi: 0 }), ...png];
    case "PNG with a see-through channel":
      return [lightProbePng(kind, { clear: true }), ...png];
    case "JPG that says no dpi": {
      const canvas = loadNodeCanvas().createCanvas(
        LIGHT_PROBE_WIDTH,
        LIGHT_PROBE_HEIGHT,
      ) as unknown as {
        getContext(kind: "2d"): {
          createImageData(w: number, h: number): { data: Uint8ClampedArray };
          putImageData(data: unknown, x: number, y: number): void;
        };
        encode(format: "jpeg", quality: number): Promise<Uint8Array>;
      };
      const context = canvas.getContext("2d");
      const image = context.createImageData(
        LIGHT_PROBE_WIDTH,
        LIGHT_PROBE_HEIGHT,
      );
      lightProbePixels(kind).forEach((v, i) =>
        image.data.set([v, v, v, 255], i * 4),
      );
      context.putImageData(image, 0, 0);
      const jpeg = new Uint8Array(await canvas.encode("jpeg", 92));
      return [jpeg, "page.jpg", "image/jpeg"];
    }
  }
}

/** Each picture's PDF without the step: what the others are held against. */
const withoutStep = new Map<string, Uint8Array>();

async function picture(
  name: LightPicture,
  kind: LightProbeKind,
  step: LightStep,
): Promise<LightPictureRun> {
  const [bytes, filename, contentType] = await pictureFile(name, kind);
  const began = performance.now();
  const run = await runThroughExecutorOrder({
    tool: "ocr-pdf",
    input: { bytes, filename, contentType },
    options: { languages: ["eng"], outputMode: "both" },
    registry: createProcessorRegistry({ ocr: ocrDeps(step) }),
    env,
  });
  const ms = Math.round(performance.now() - began);
  const [pdf, txt] = run.stage === "delivered" ? run.result.artifacts : [];
  if (run.stage !== "delivered" || !pdf || !txt) {
    console.log(`  (${name}, ${kind}, step ${step}: ${run.stage})`);
    return {
      share: null,
      text: "",
      samePage: false,
      ms,
      confidence: null,
      bytes: 0,
    };
  }
  const key = `${name} ${kind}`;
  if (step === "none") withoutStep.set(key, pdf.bytes);
  const before =
    withoutStep.get(key) ??
    (await picture(name, kind, "none"), withoutStep.get(key));
  const text = new TextDecoder().decode(txt.bytes);
  return {
    share: lightProbeShare(text),
    text,
    samePage: before ? await samePageDrawn(before, pdf.bytes) : false,
    ms,
    confidence: run.result.results?.ocr?.meanConfidence ?? null,
    bytes: pdf.bytes.length,
  };
}

async function word(): Promise<number | null> {
  const run = await runThroughExecutorOrder({
    tool: "pdf-to-word",
    input: job(lightProbePdf()),
    options: { ocr: true, languages: ["eng"] },
    registry: createProcessorRegistry({
      ocr: ocrDeps("ours"),
      pdfOfficeExport: isolatedPdfOfficeExportDeps(env),
    }),
    env,
  });
  if (run.stage !== "delivered") return null;
  return lightProbeShare(
    (await readDocxParagraphs(run.artifact.bytes)).join(" "),
  );
}

runLightProof({
  missing: () =>
    ["ocrmypdf", "tesseract", "pdftoppm", "python3"].find(
      (b) => !resolveOnPath(b),
    ) ?? null,
  pythonChecks: async () => {
    const python = pythonWithPillow();
    return python ? runLightChecks(python) : null;
  },
  startUp: (step) =>
    unevenLightProblem(env, {
      ocr: (withStep) => ocrDeps(withStep ? step : "none"),
    }),
  ocr,
  picture,
  word,
})
  .catch((error: Error) => {
    console.error(`FATAL: ${error.message}`);
    return 1;
  })
  .then((code) => {
    rmSync(dir, { recursive: true, force: true });
    process.exit(code);
  });
