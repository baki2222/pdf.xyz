/**
 * `pnpm worker:svg-proof` — PDF to SVG inside the built worker image: real
 * jobs through the real processor and the image's own mutool, each file read
 * back (`src/lib/workers/pdf-to-svg/image-proof.ts`): letters as shapes and as
 * text, a ZIP of two chosen pages, a turned page, a layer with an odd name, JPEGs
 * whose colours only the PDF knows, two clips, two repeating patterns, letters
 * with an outline, a blank page and one of which nothing came, letters in a
 * column, a page in print colours through the image's own Ghostscript, three
 * alphabets whose letters Ghostscript would spoil and a picture it leaves out
 * (each with a run that does not look after it), and controls that the verdict
 * must refuse.
 * Then the question the heartbeat publishes as `pdfToSvg`, asked the same way
 * the daemon asks it.
 *
 * Exit codes: 0 = proven; 1 = a check failed (print colours too, where there
 * is no Ghostscript); 2 = this image has no mutool.
 * Run by `.github/workflows/container.yml`; no secret, queue, store or user
 * document is touched.
 */
import { spawnSync } from "node:child_process";
import { readNotoTtf } from "@/lib/pdf/noto-source";
import { setFontByteSource } from "@/lib/pdf/unicode-font";
import { isolatedPdfToSvgDeps } from "@/lib/workers/isolate/deps";
import { stopIsolation } from "@/lib/workers/isolate/runner";
import { provesPdfToSvg } from "@/lib/workers/pdf-to-svg/capability";
import { runSvgImageProof } from "@/lib/workers/pdf-to-svg/image-proof";
import { pdfToSvgDeps } from "@/lib/workers/pdf-to-svg/native";

// One proof page has a word in a font of its own, which a browser would fetch
// from the site.
setFontByteSource(async (pack) => readNotoTtf(pack));

async function main(): Promise<number> {
  const version = spawnSync("mutool", ["-v"], { encoding: "utf8" });
  if (version.error) {
    console.log("CANNOT CONCLUDE — mutool is not available in this image.");
    return 2;
  }
  console.log(`${version.stderr}${version.stdout}`.trim());
  const deps = pdfToSvgDeps(process.env);
  console.log(
    `Ghostscript for print colours: ${deps.toScreenColours ? "yes" : "NO"}`,
  );
  const { ok, lines } = await runSvgImageProof(deps, {
    daemon: isolatedPdfToSvgDeps(process.env),
    withoutLetters: pdfToSvgDeps(process.env, {
      readLetters: async () => null,
    }),
    withoutPictures: pdfToSvgDeps(process.env, {
      poppler: () => Promise.reject(new Error("not asked")),
    }),
  });
  await stopIsolation();
  for (const line of lines) console.log(line);
  const capability = await provesPdfToSvg(deps);
  console.log(`the start-up proof (pdfToSvg): ${capability ? "yes" : "NO"}`);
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
