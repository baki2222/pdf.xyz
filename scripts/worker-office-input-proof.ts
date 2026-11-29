/**
 * `pnpm worker:office-input-proof` — OpenDocument and RTF input, inside the
 * built worker image: an .odt and an .rtf through Word to PDF, an .ods
 * through Excel to PDF and an .odp through PowerPoint to PDF, each through
 * the real engine (`runOfficeToPdf`, its content check included) and the real
 * LibreOffice runner, and each PDF read by the image's own pdftotext for its
 * pages and its distinctive word. An OpenDocument spreadsheet named .odt, and
 * random bytes named .rtf, must be refused before LibreOffice runs. And the
 * files this image's LibreOffice locked with a password
 * (`src/tests/odf-locked-fixtures/`) must be named password-protected before
 * it runs, while LibreOffice handed them directly makes no PDF. And a CSV
 * per Delimiter and Character set choice (competitor audit #18), each read
 * right with its choice and wrong with the choice a reader would otherwise
 * get. And value-rich CSVs, converted with Auto and with no import options,
 * must print the same values. And CSVs named with a Cyrillic, a Bengali and
 * a CJK stem must print that stem in the page header and never "input",
 * beside a control named input.csv that must print "input". And Landscape
 * with fit on a wide .csv, .ods and .xls, judged on each PDF. And (audit
 * wave 2 powerpoint-to-pdf#2) a three-slide deck, written by this image's
 * LibreOffice as .pptx and .ppt and then named .ppsx, .potx, .pps and .pot
 * (the .ppsx and .potx retagged as a Show and a template), each through
 * PowerPoint to PDF: two pages, the two visible slides' words, not the
 * hidden one's. And (powerpoint-to-pdf#3) the same deck with Include
 * speaker notes and Include hidden slides: hidden adds the hidden slide's
 * page and words, notes adds a page per printed slide and the note's
 * words. See
 * `src/lib/workers/office-conversion/input-proof.ts`.
 *
 * Exit codes: 0 = proven; 1 = a check failed; 2 = an engine is not available
 * in this image. Run by `.github/workflows/container.yml`; no secret, queue,
 * store, or user document is touched, and nothing it prints is document text
 * beyond the fixtures' own proof words.
 */
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { runOfficeInputProof } from "@/lib/workers/office-conversion/input-proof";
import {
  libreOfficeConvertArgs,
  libreOfficeEnv,
  nativeOfficeConversionDeps,
  probeLibreOfficeFromConfig,
} from "@/lib/workers/office-conversion/native";
import { resolveNativeOfficeConversionConfig } from "@/lib/workers/office-conversion/native-config";
import { pdfOfficeExportDeps } from "@/lib/workers/pdf-office-export/native";
import {
  OFFICE_INPUT_FIXTURES,
  SLIDE_DECK_WORDS,
  odsWith,
  slideDeckOdp,
  wideSheetCsv,
  wideSheetOds,
} from "@/tests/office-input-fixtures";
import {
  EXCEL_TO_PDF_TOOL,
  POWERPOINT_TO_PDF_TOOL,
  runOfficeToPdf,
} from "@/lib/workers/office-conversion/engine";
import {
  retagPptx,
  slidePdfVerdict,
} from "@/lib/workers/office-conversion/slide-inputs-proof";
import { sheetLayoutProofVerdict } from "@/lib/workers/office-conversion/sheet-layout-proof";
import { lockedOdfFixtures } from "@/tests/locked-odf";
import {
  CSV_CHARSET_CASES,
  CSV_CHOICE_CASES,
  CSV_DEFAULT_CASES,
  CSV_FILE_NAME_CASES,
} from "@/tests/csv-charset-fixtures";

/**
 * The wide sheet as a real .xls (review of excel-to-pdf#1, 2026-11-28: the
 * .csv and .ods were proved here, the .xls was not), written from the .ods
 * by THIS image's LibreOffice, so no binary fixture is checked in. An .xls
 * is an OLE compound file, D0 CF 11 E0; anything else is refused.
 */
async function wideSheetXls(ods: Uint8Array): Promise<Uint8Array> {
  const config = resolveNativeOfficeConversionConfig(process.env);
  const binary = probeLibreOfficeFromConfig(config);
  if (!binary) throw new Error("no LibreOffice to write the .xls from");
  const dir = await mkdtemp(path.join(tmpdir(), "pdfxyz-xls-"));
  try {
    const input = path.join(dir, "wide.ods");
    await writeFile(input, ods);
    await promisify(execFile)(
      binary,
      libreOfficeConvertArgs(input, dir, null, "xls:MS Excel 97"),
      { timeout: config.timeoutMs, env: libreOfficeEnv(process.env) },
    );
    const out = new Uint8Array(await readFile(path.join(dir, "wide.xls")));
    if (out[0] !== 0xd0 || out[1] !== 0xcf || out[2] !== 0x11)
      throw new Error("the written .xls is not an OLE compound file");
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The deck as a .pptx or .ppt, written from the .odp by THIS image's
 * LibreOffice (audit wave 2 powerpoint-to-pdf#2), so no binary fixture is
 * checked in. A .pptx is a ZIP, a .ppt an OLE compound file.
 */
async function deckAs(
  odp: Uint8Array,
  ext: "pptx" | "ppt",
): Promise<Uint8Array> {
  const config = resolveNativeOfficeConversionConfig(process.env);
  const binary = probeLibreOfficeFromConfig(config);
  if (!binary) throw new Error(`no LibreOffice to write the .${ext} from`);
  const dir = await mkdtemp(path.join(tmpdir(), "pdfxyz-deck-"));
  try {
    const input = path.join(dir, "deck.odp");
    await writeFile(input, odp);
    const target =
      ext === "pptx"
        ? "pptx:Impress MS PowerPoint 2007 XML"
        : "ppt:MS PowerPoint 97";
    await promisify(execFile)(
      binary,
      libreOfficeConvertArgs(input, dir, null, target),
      { timeout: config.timeoutMs, env: libreOfficeEnv(process.env) },
    );
    const out = new Uint8Array(await readFile(path.join(dir, `deck.${ext}`)));
    const zip = out[0] === 0x50 && out[1] === 0x4b;
    const ole = out[0] === 0xd0 && out[1] === 0xcf;
    if (ext === "pptx" ? !zip : !ole)
      throw new Error(`the written .${ext} is not the right container`);
    return out;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The four Show and template files, from the deck (powerpoint-to-pdf#2). */
async function showAndTemplateFiles(
  odp: Uint8Array,
): Promise<[string, Uint8Array][]> {
  const pptx = await deckAs(odp, "pptx");
  const ppt = await deckAs(odp, "ppt");
  return [
    ["deck.ppsx", await retagPptx(pptx, "slideshow")],
    ["deck.potx", await retagPptx(pptx, "template")],
    ["deck.pps", ppt],
    ["deck.pot", ppt],
  ];
}

async function main(): Promise<number> {
  const libreoffice = nativeOfficeConversionDeps(process.env).libreoffice;
  // The same runner, importing every file with NO options: the baseline the
  // CSV default-import check compares Auto's output against.
  const libreofficeNoOptions = nativeOfficeConversionDeps(process.env, {
    importFilter: () => null,
  }).libreoffice;
  const extract = pdfOfficeExportDeps(process.env).extract;
  if (!libreoffice || !libreofficeNoOptions || !extract) {
    console.log(
      `CANNOT CONCLUDE — ${!libreoffice ? "LibreOffice" : "pdftotext"} is not available in this image.`,
    );
    return 2;
  }
  const result = await runOfficeInputProof({
    libreoffice,
    extract: (pdf) => extract(pdf),
    fixtures: OFFICE_INPUT_FIXTURES,
    spreadsheetBytes: await odsWith("Renamed"),
    ...lockedOdfFixtures(),
    csv: CSV_CHARSET_CASES,
    csvChoices: CSV_CHOICE_CASES,
    libreofficeNoOptions,
    csvDefaults: CSV_DEFAULT_CASES,
    csvFileNames: CSV_FILE_NAME_CASES,
  });
  for (const line of result.lines) console.log(line);
  // Audit wave 2 excel-to-pdf#1: Landscape and fit on a .csv, an .ods and
  // an .xls, each saved as .xlsx by this image's LibreOffice first, judged
  // on the PDF by the same verdict the production .xlsx proof uses.
  let layoutOk = true;
  const ods = await wideSheetOds();
  const sheets: [string, Uint8Array][] = [
    ["wide.csv", wideSheetCsv()],
    ["wide.ods", ods],
  ];
  try {
    sheets.push(["wide.xls", await wideSheetXls(ods)]);
  } catch (error) {
    console.log(
      `page setup (wide.xls): FAIL — ${(error as Error).message.split("\n")[0]}`,
    );
    layoutOk = false;
  }
  for (const [name, bytes] of sheets) {
    const run = await runOfficeToPdf(
      EXCEL_TO_PDF_TOOL,
      bytes,
      name,
      { libreoffice },
      undefined,
      {
        onePagePerSheet: false,
        orientation: "landscape",
        fitColumnsToWidth: true,
      },
    );
    if (!run.ok) {
      console.log(`page setup (${name}): FAIL — ${run.kind}: ${run.message}`);
      layoutOk = false;
      continue;
    }
    const text = await extract(run.output);
    const verdict = await sheetLayoutProofVerdict(
      run.output,
      text.pages.map((p) => p.text),
    );
    console.log(
      `page setup (${name}): ${verdict.ok ? "ok" : "FAIL"} — ${verdict.detail}`,
    );
    layoutOk &&= verdict.ok;
  }
  // Audit wave 2 powerpoint-to-pdf#2: Show and template files.
  let slidesOk = true;
  const deck = await slideDeckOdp();
  const visible = SLIDE_DECK_WORDS.slides.filter(
    (_, i) => i !== SLIDE_DECK_WORDS.hidden,
  );
  try {
    for (const [name, bytes] of await showAndTemplateFiles(deck)) {
      const run = await runOfficeToPdf(POWERPOINT_TO_PDF_TOOL, bytes, name, {
        libreoffice,
      });
      if (!run.ok) {
        console.log(
          `show/template (${name}): FAIL — ${run.kind}: ${run.message}`,
        );
        slidesOk = false;
        continue;
      }
      const text = await extract(run.output);
      const verdict = slidePdfVerdict(
        text.pages.map((p) => p.text),
        {
          pages: visible.length,
          words: visible,
          absent: [SLIDE_DECK_WORDS.slides[SLIDE_DECK_WORDS.hidden]],
        },
      );
      console.log(
        `show/template (${name}): ${verdict.ok ? "ok" : "FAIL"} — ${verdict.detail}`,
      );
      slidesOk &&= verdict.ok;
    }
  } catch (error) {
    console.log(
      `show/template: FAIL — ${(error as Error).message.split("\n")[0]}`,
    );
    slidesOk = false;
  }
  // Audit wave 2 powerpoint-to-pdf#3: notes pages and hidden slides, each
  // way, on the .odp itself.
  const all = SLIDE_DECK_WORDS.slides;
  const hiddenWord = all[SLIDE_DECK_WORDS.hidden]!;
  const exportCases: [
    string,
    { notes: boolean; hidden: boolean },
    number,
    string[],
    string[],
  ][] = [
    [
      "neither",
      { notes: false, hidden: false },
      visible.length,
      [...visible],
      [hiddenWord, SLIDE_DECK_WORDS.note],
    ],
    [
      "hidden slides",
      { notes: false, hidden: true },
      all.length,
      [...all],
      [SLIDE_DECK_WORDS.note],
    ],
    [
      "speaker notes",
      { notes: true, hidden: false },
      visible.length * 2,
      [...visible, SLIDE_DECK_WORDS.note],
      [hiddenWord],
    ],
    [
      "both",
      { notes: true, hidden: true },
      all.length * 2,
      [...all, SLIDE_DECK_WORDS.note],
      [],
    ],
  ];
  for (const [label, slides, pages, words, absent] of exportCases) {
    const run = await runOfficeToPdf(
      POWERPOINT_TO_PDF_TOOL,
      deck,
      "deck.odp",
      { libreoffice },
      undefined,
      undefined,
      undefined,
      slides,
    );
    if (!run.ok) {
      console.log(
        `notes/hidden (${label}): FAIL — ${run.kind}: ${run.message}`,
      );
      slidesOk = false;
      continue;
    }
    const text = await extract(run.output);
    const verdict = slidePdfVerdict(
      text.pages.map((p) => p.text),
      { pages, words, absent },
    );
    console.log(
      `notes/hidden (${label}): ${verdict.ok ? "ok" : "FAIL"} — ${verdict.detail}`,
    );
    slidesOk &&= verdict.ok;
  }
  const ok = result.ok && layoutOk && slidesOk;
  console.log(ok ? "PROVEN" : "FAIL");
  return ok ? 0 : 1;
}

main().then(
  (code) => process.exit(code),
  (error: unknown) => {
    console.log(`FAIL — ${(error as Error).message.split("\n")[0]}`);
    process.exit(1);
  },
);
