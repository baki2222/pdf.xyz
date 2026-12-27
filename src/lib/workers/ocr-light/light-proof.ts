/**
 * `pnpm worker:ocr-light-proof`: a page in uneven light, read by the BUILT
 * worker image's own OCRmyPDF, Tesseract, Python and Pillow.
 *
 *   1. The checks of `even_light.py` itself, on the image's Python: this is
 *      the run that has to happen, a test run without Pillow skips them.
 *   2. The start-up proof (`./light-capability`) says yes.
 *   3. It says NO for an image without the step and for one whose step cannot
 *      be loaded, and there and when the step breaks on a page, the job is
 *      still delivered and reads what it read before the step existed.
 *   4. Beside Redo, Clean up, Straighten and Turn upright the words are read,
 *      and where the page is not redrawn it is the one that was sent.
 *   5. A page in even light gives the same text with the step and without.
 *   6. PDF to Word reads the page too: the words are in the document.
 *   7. The page sent as a JPG or PNG, which Tesseract reads without OCRmyPDF:
 *      the words are read, with the confidence figures; the page in the file
 *      is the one Tesseract makes of the picture without the step, no larger;
 *      a broken step costs no job; in even light nothing changes.
 * It also prints, and does not judge, what Turn upright makes of the page
 * upside down: OCRmyPDF looks at that on a copy that still has its shadow.
 *
 * Exit codes: 0 = proven; 1 = a check failed; 2 = an engine is missing. The
 * output is counts and verdicts; the only document is the generated page.
 */
import { LIGHT_LOST_SHARE, LIGHT_READ_SHARE } from "./light-capability";
import type { LightProbeKind } from "./light-probe";

/** One line of `src/tests/ocr-light/check_even_light.py`'s answer. */
export interface LightCheck {
  name: string;
  ok: boolean;
  detail: string;
}

/** Which step a run gets: the product's, none, or one that is broken. */
export type LightStep = "ours" | "none" | "does not load" | "breaks on a page";
export interface LightRun {
  /** The share of the page's words in the text, null when not delivered. */
  share: number | null;
  text: string;
  /** Is the page in the file, drawn, the one that was sent? */
  samePage: boolean;
  ms: number;
}

/** The page as a picture file of each kind `./picture` has a road for. */
export const LIGHT_PICTURES = [
  "JPG that says no dpi",
  "PNG",
  "PNG that says no dpi",
  "PNG with a see-through channel",
] as const;
export type LightPicture = (typeof LIGHT_PICTURES)[number];
export interface LightPictureRun extends LightRun {
  /** Tesseract's mean confidence, null when there is no figure. */
  confidence: number | null;
  /** The size of the searchable PDF. */
  bytes: number;
}

export interface LightProofDeps {
  /** What the image lacks for this proof, or null. */
  missing: () => string | null;
  /** The checks of the Python file, or null where Python has no Pillow. */
  pythonChecks: () => Promise<LightCheck[] | null>;
  /** The start-up proof with that step: why it says no, or null for yes. */
  startUp: (step: LightStep) => Promise<string | null>;
  /** One OCR PDF job. */
  ocr: (
    page: LightProbeKind,
    step: LightStep,
    choices?: Record<string, unknown>,
  ) => Promise<LightRun>;
  /**
   * One OCR PDF job on a picture. Its `samePage` is against the page the same
   * picture gets without the step.
   */
  picture: (
    picture: LightPicture,
    page: LightProbeKind,
    step: LightStep,
  ) => Promise<LightPictureRun>;
  /** The page's words that a PDF to Word job with OCR puts in its document. */
  word: () => Promise<number | null>;
  log?: (line: string) => void;
}

export async function runLightProof(deps: LightProofDeps): Promise<0 | 1 | 2> {
  const log = deps.log ?? ((line: string) => console.log(line));
  let failed = 0;
  const check = (ok: boolean, name: string, detail: string) => {
    log(`${ok ? "PASS" : "FAIL"} ${name}: ${detail}`);
    if (!ok) failed += 1;
  };
  const lacks = deps.missing();
  if (lacks) {
    log(`MISSING ${lacks}: this proof cannot run in this image.`);
    return 2;
  }
  const percent = (share: number | null) =>
    share === null ? "not delivered" : `${Math.round(share * 100)}% of words`;
  const read = (share: number | null) =>
    share !== null && share >= LIGHT_READ_SHARE;

  const python = await deps.pythonChecks();
  check(
    python !== null && python.length > 0,
    "the image's Python has Pillow",
    python ? `${python.length} checks ran` : "no",
  );
  for (const c of python ?? []) check(c.ok, `python: ${c.name}`, c.detail);

  const yes = await deps.startUp("ours");
  check(yes === null, "the start-up proof says yes", yes ?? "yes");
  for (const step of ["none", "does not load"] as const) {
    const why = await deps.startUp(step);
    check(why !== null, `the start-up proof says no, step: ${step}`, `${why}`);
  }

  const before = await deps.ocr("shadow", "none");
  check(
    before.share !== null && before.share <= LIGHT_LOST_SHARE,
    "CONTROL: without the step words are lost",
    `${percent(before.share)}, ${before.ms} ms`,
  );
  const lit = await deps.ocr("shadow", "ours");
  check(
    read(lit.share) && lit.samePage,
    "with the step the page is read, and is the one that was sent",
    `${percent(lit.share)}, same page ${lit.samePage}, ${lit.ms} ms`,
  );
  for (const step of ["does not load", "breaks on a page"] as const) {
    const run = await deps.ocr("shadow", step);
    check(
      run.share !== null && run.text === before.text,
      `a step that ${step} costs no job, and reads as before`,
      percent(run.share),
    );
  }

  for (const [name, choices, redrawn] of [
    ["Redo existing OCR", { redoOcr: true }, false],
    ["Clean up noisy scans", { cleanScan: true }, false],
    ["Turn pages upright", { rotatePages: true }, false],
    ["Straighten crooked pages", { deskew: true }, true],
  ] as const) {
    const run = await deps.ocr("shadow", "ours", choices);
    check(
      read(run.share) && (redrawn || run.samePage),
      `with ${name}`,
      `${percent(run.share)}${redrawn ? "" : `, same page ${run.samePage}`}`,
    );
  }

  const [even, plain] = [
    await deps.ocr("even", "ours"),
    await deps.ocr("even", "none"),
  ];
  check(
    read(even.share) && even.text === plain.text,
    "a page in even light gives the same text with the step and without",
    `${percent(even.share)}, ${even.ms} and ${plain.ms} ms`,
  );

  const word = await deps.word();
  check(read(word), "PDF to Word reads the page", percent(word));

  for (const name of LIGHT_PICTURES) {
    const dark = await deps.picture(name, "shadow", "none");
    check(
      dark.share !== null && dark.share <= LIGHT_LOST_SHARE,
      `CONTROL: ${name}, without the step words are lost`,
      `${percent(dark.share)}, ${dark.ms} ms, ${dark.bytes} bytes`,
    );
    const run = await deps.picture(name, "shadow", "ours");
    check(
      read(run.share) && run.samePage && run.confidence !== null,
      `${name}: read, with its confidence, and the picture is not changed`,
      `${percent(run.share)}, same page ${run.samePage}, confidence ${dark.confidence?.toFixed(2)} to ${run.confidence?.toFixed(2)}, ${run.ms} ms`,
    );
    check(
      run.bytes > 0 && run.bytes <= dark.bytes * 1.5,
      `${name}: the PDF is not much larger`,
      `${run.bytes} bytes`,
    );
    const [lit, plainly] = [
      await deps.picture(name, "even", "ours"),
      await deps.picture(name, "even", "none"),
    ];
    check(
      read(lit.share) && lit.samePage && lit.text === plainly.text,
      `${name}: in even light it is read as before`,
      percent(lit.share),
    );
    for (const step of ["does not load", "breaks on a page"] as const) {
      const broken = await deps.picture(name, "shadow", step);
      check(
        broken.share !== null && broken.text === dark.text && broken.samePage,
        `${name}: a step that ${step} costs no job, and reads as before`,
        percent(broken.share),
      );
    }
  }

  const turned = await deps.ocr("upside down", "ours", { rotatePages: true });
  log(
    `NOTE upside down in the shadow, with Turn pages upright: ${percent(turned.share)}`,
  );
  log(
    failed === 0
      ? "PROVEN: a page in uneven light is read, and the page itself is not changed."
      : `NOT PROVEN: ${failed} check(s) failed.`,
  );
  return failed === 0 ? 0 : 1;
}
