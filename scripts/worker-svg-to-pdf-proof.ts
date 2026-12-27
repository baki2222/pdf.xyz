/**
 * `pnpm worker:svg-to-pdf-proof` — SVG to PDF inside the built worker image:
 * the drawings of `@/tests/svg-corpus` through the real engine and the image's
 * own Chromium, each page read back for its size and words and compared with
 * Chromium's own picture of the drawing; a ruler measured; files that must be
 * refused; and controls that must be found wrong
 * (`src/lib/workers/svg-to-pdf/image-proof.ts`). Then the question the
 * heartbeat publishes as `svgToPdf`, asked the way the daemon asks it.
 *
 * Exit codes: 0 = proven; 1 = a check failed; 2 = this image has no Chromium.
 * Run by `.github/workflows/container.yml`; no secret, queue, store or user
 * document is touched, and it needs no network.
 */
import { createNativeChromiumPdfRunner } from "@/lib/workers/html-render/native";
import { resolveNativeHtmlRenderConfig } from "@/lib/workers/html-render/native-config";
import { isolatedSvgToPdfDeps } from "@/lib/workers/isolate/deps";
import { stopIsolation } from "@/lib/workers/isolate/runner";
import { provesSvgToPdf } from "@/lib/workers/svg-to-pdf/capability";
import {
  runDrawingImageProof,
  TIGHT_MEMORY_BYTES,
} from "@/lib/workers/svg-to-pdf/image-proof";
import { nativeSvgToPdfDeps } from "@/lib/workers/svg-to-pdf/native";
import { SVG_CORPUS } from "@/tests/svg-corpus";

async function main(): Promise<number> {
  const requests: string[] = [];
  const deps = nativeSvgToPdfDeps(process.env, {
    onRequest: ({ url }) => requests.push(url),
  });
  if (!deps.printer) {
    console.log("CANNOT CONCLUDE — Chromium is not available in this image.");
    return 2;
  }
  const { ok, lines } = await runDrawingImageProof({
    deps,
    runner: createNativeChromiumPdfRunner(
      resolveNativeHtmlRenderConfig(process.env),
    ),
    requests: () => requests,
    samples: SVG_CORPUS,
    short: nativeSvgToPdfDeps({
      ...process.env,
      PDFXYZ_HTML_RENDER_TIMEOUT_MS: "4000",
    }),
    tight: nativeSvgToPdfDeps({
      ...process.env,
      PDFXYZ_SVG_MAX_MEMORY_BYTES: String(TIGHT_MEMORY_BYTES),
    }),
  });
  for (const line of lines) console.log(line);
  const capability = await provesSvgToPdf(isolatedSvgToPdfDeps(process.env));
  await stopIsolation();
  console.log(`the start-up proof (svgToPdf): ${capability ? "yes" : "NO"}`);
  console.log(ok && capability ? "PROVEN" : "FAIL");
  return ok && capability ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.log(`FAIL — ${(error as Error).message.split("\n")[0]}`);
    process.exit(1);
  },
);
