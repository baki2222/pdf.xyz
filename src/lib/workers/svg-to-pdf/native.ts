import { resolveNativeHtmlRenderConfig } from "../html-render/native-config";
import {
  createNativeChromiumPdfRunner,
  probeChromiumFromConfig,
  type ChromiumSeams,
} from "../html-render/native";
import type { SvgToPdfDeps } from "./engine";
import { resolveNativeSvgToPdfConfig } from "./native-config";
import { createDrawingPrinter } from "./render";

/**
 * SVG to PDF's dependencies: the HTML renderer's Chromium (the same binary,
 * switch, time bound and output cap, `PDFXYZ_HTML_RENDER_*`) with this
 * engine's own input ceiling and a limit on the browser's memory.
 */
export function nativeSvgToPdfDeps(
  env: Record<string, string | undefined> = process.env,
  seams: ChromiumSeams = {},
): SvgToPdfDeps {
  const { maxInputBytes, maxMemoryBytes } = resolveNativeSvgToPdfConfig(env);
  const html = { ...resolveNativeHtmlRenderConfig(env), maxMemoryBytes };
  return {
    ...(probeChromiumFromConfig(html, seams)
      ? {
          printer: createDrawingPrinter(
            createNativeChromiumPdfRunner(html, seams),
            { maxOutputBytes: html.maxOutputBytes },
            seams.onRequest ? { onRequest: seams.onRequest } : {},
          ),
        }
      : {}),
    limits: { maxInputBytes },
  };
}
