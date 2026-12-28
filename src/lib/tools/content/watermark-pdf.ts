import type { ToolContent } from "./types";
import { RUNNER_FILE_CEILINGS } from "@/lib/tools/file-ceilings";
import {
  SETTINGS_BATCH_TOOLS,
  WATERMARK_BATCH_PAGES_NOTE,
  batchLimitsSentence,
} from "@/lib/batch/tools";
import { FONT_PACKS, UNSUPPORTED_SCRIPTS } from "@/lib/pdf/font-packs";
import {
  DEFAULT_IMAGE_ROTATION,
  DEFAULT_TEXT_ROTATION,
  TILE_FIT,
  TILE_FONT_SIZE,
  WATERMARK_FIT,
  WATERMARK_TILE_ROWS,
  WATERMARK_TILE_SPACINGS,
} from "@/lib/pdf/watermark";
import { MIN_READABLE_WATERMARK_PT } from "@/lib/tools/watermark-readability";
import { MAX_TILES_PER_PAGE } from "@/lib/pdf/stamp-tiles";
import {
  STAMP_FONT_FAMILIES,
  STAMP_FONT_LABELS,
  STAMP_POSITIONS,
} from "@/lib/pdf/stamp";

/**
 * The watermark runner's input gate: `SinglePdfRunner` → `useSinglePdf` →
 * `validatePdfFile(file)` with its default cap, which is the constant
 * `RUNNER_FILE_CEILINGS.watermark` names. Converted the way
 * `toolFileCeilingMb` converts it, so the page and the refusal agree.
 */
const CEILING_MB = Math.round(RUNNER_FILE_CEILINGS.watermark / (1024 * 1024));

/** How much of the visible page a shrunk mark may span, from the engine. */
const WATERMARK_FIT_PERCENT = Math.round(WATERMARK_FIT * 100);

/** How much of the page one tiled copy may span, from the engine. */
const TILE_FIT_PERCENT = Math.round(TILE_FIT * 100);

const listFormat = new Intl.ListFormat("en", { type: "conjunction" });
const listOr = new Intl.ListFormat("en", { type: "disjunction" });

/** Tile spacing's and Tile rows' choices, as the runner labels them. */
const TILE_SPACING_NAMES = listOr.format(
  WATERMARK_TILE_SPACINGS.map((s) => s.label),
);
const TILE_ROW_NAMES = listOr.format(
  WATERMARK_TILE_ROWS.map((r) => r.label.toLowerCase()),
);

/**
 * Scripts that need a downloaded Noto face, read from the shipped font packs
 * rather than typed: pack labels such as "Latin, Greek, Cyrillic and
 * Devanagari" are split into single names, and Latin is dropped because plain
 * Western text is drawn with the built-in standard face (accented Latin beyond
 * that set is named separately in the copy).
 *
 * SCRIPT packs only, the same role filter SUPPORTED_SCRIPTS uses. Until
 * 2026-10-07 this split every pack's label, so the Geist Mono pack (role
 * "monospace", label "monospace") was listed as a script the watermark is
 * drawn in from "the matching Noto typeface". The watermark asks for the
 * "bold" face, and packsForFace offers the monospace pack only to "mono".
 */
const EXTRA_SCRIPTS = listFormat.format([
  ...new Set(
    FONT_PACKS.filter((pack) => pack.role === "script")
      .flatMap((pack) => pack.label.split(/, | and /))
      .filter((name) => name !== "Latin"),
  ),
]);

/** Scripts refused because layout is left-to-right only, from the refusal table. */
const RTL_REFUSED = listFormat.format(
  UNSUPPORTED_SCRIPTS.filter((s) => /right to left/.test(s.reason)).map(
    (s) => s.name,
  ),
);

/**
 * One script refused only because no face ships for it, taken from the same
 * table, so the example goes away the day that face is added.
 */
const NO_FACE_EXAMPLE =
  UNSUPPORTED_SCRIPTS.find((s) => /^no .* face is shipped$/.test(s.reason))
    ?.name ?? "a script with no shipped face";

/*
 * Behaviour claims below were checked on 2026-09-27 by running `addWatermark`
 * (src/lib/pdf/watermark.ts) on a generated two-page PDF with a title, an
 * author, a filled text field and one page carrying /Rotate 90:
 *   - output kept 2 pages, rotations [0, 90], title and author, the field
 *     "name" and its typed value (the form was not flattened);
 *   - the file came out as `Quarterly Report-watermarked.pdf`;
 *   - Arabic text was refused with the right-to-left message, and blank text
 *     with "Enter the watermark text to stamp.".
 * A second probe the same day (fonts read from node_modules through
 * `setFontByteSource`, the TTFs the copy step ships): Hebrew was refused with
 * the right-to-left reason, Thai with "no Thai face is shipped", "Łódź" was
 * stamped through the Noto path, and "CONFIDENTIAL — Ünïcödé" through the
 * built-in face.
 * Read from the code, not measured: the mark is `page.drawText` on every page
 * (no page picker, no position control, no image input, no tiling). SUPERSEDED,
 * history kept: "no fit-to-width, centred … on `page.getSize()`, … so a
 * CropBox set by Crop PDF is ignored". `watermarkPdf` now treats the size as
 * a ceiling (`fitWatermarkScale`: the tilted text spans at most WATERMARK_FIT
 * of the visible box on each axis, with no lower floor), centres on
 * `visibleBox(page)` (CropBox ∩ MediaBox), and the runner reports "Shrunk to
 * fit on K of N pages"; its slider is labelled "Max font size". The tilt adds
 * the page's /Rotate. `stampProducer`
 * rewrites Producer and Creator, and `doc.save()` writes the whole file anew
 * after new page content is appended, so an existing signature's byte range no
 * longer matches. SUPERSEDED, history kept: "The runner has no preview".
 * Since audit watermark-pdf#1 (2026-11-22) it draws the page with the mark
 * over it (`watermark-preview.tsx`), placed by the engine's own layout
 * (`watermarkPreviewLayout`, held to pdf.js's reading of the saved file by
 * `watermark-point.test.ts`), and a mark dragged there is run at that
 * point. "Back to adjust" clears the
 * result and nothing else (`onAdjust` = the run's `reset`), so the options
 * and the loaded file survive it, while "Start over" clears the loaded file
 * (`onReset` = `clear` in useSinglePdf). Until Back to adjust existed the FAQ
 * said changing a setting meant Start over and the file again
 * (unbacked-claims rule 6 holds that sentence).
 * JPG to PDF / PNG to PDF paint a full-page white rectangle under the image
 * (image-to-pdf.ts), so their output is opaque when used as an overlay.
 * Overlay / Stamp has its own Opacity slider (10-100 in overlay-runner.tsx)
 * and, for a multi-page overlay, the paging modes in OVERLAY_PAGINGS, so the
 * FAQ says "a page from a second PDF" and "washes them out", not "hides".
 * The slider bounds (opacity, rotation, font size) are inline literals in
 * watermark-runner.tsx with no exported constant, so this copy names the
 * controls and does not state their ranges.
 */

/*
 * 2026-10-24 (feat/stamp-options): the "no page picker, no position control,
 * no image input, no tiling" line above is SUPERSEDED, history kept.
 * `watermarkPdf` now takes `position` (the nine STAMP_POSITIONS cells, or
 * "tile"), `pages` (parsed by `parsePageList`, the parser Extract and Remove
 * pages use), `font` (Helvetica, Times or Courier for Western text), `layer`
 * ("behind" moves the mark's content stream in front of the page's own), and
 * `image` (PNG or JPEG, `scale` = width as a share of the visible page
 * width). Each was checked on the saved bytes by `stamp-options.test.ts`:
 * an image XObject in each of the nine cells, including on a /Rotate 90
 * page; more than one tile, each wholly inside the visible box; only the
 * listed pages stamped; the asked-for ink and BaseFont; and, behind, the mark
 * painted before a full-page opaque rectangle — which is why the copy says
 * opaque content hides it. A non-Western mark is still drawn from a
 * downloaded font in its regular weight whatever Font says: the bold faces
 * have no Unicode cut, and the watermark always asks for bold.
 */
const POSITION_COUNT = STAMP_POSITIONS.length;
const FONT_NAMES = listFormat.format(
  STAMP_FONT_FAMILIES.map((family) => STAMP_FONT_LABELS[family]),
);
const FONT_NAMES_OR = new Intl.ListFormat("en", { type: "disjunction" }).format(
  STAMP_FONT_FAMILIES.map((family) => STAMP_FONT_LABELS[family]),
);

const content: ToolContent = {
  slug: "watermark-pdf",

  seoTitle: "Watermark PDF — Text or Logo, No Upload",

  metaDescription:
    "Stamp CONFIDENTIAL, DRAFT or your logo on PDF pages: any position or tiled, chosen pages, opacity, angle, font and color. Your PDF stays in your browser.",

  intro: [
    `Add Watermark stamps a line of text or a picture on the pages of a PDF: CONFIDENTIAL, DRAFT, a recipient's name, or your logo as a PNG or JPEG. The Text field starts with CONFIDENTIAL typed in, and switching the Watermark type to Image takes a picture instead. Opacity, Rotation and Max font size sliders shape a text mark, which can be set in ${FONT_NAMES} and in Gray, Red, Blue or a Custom color; for a picture, the Image size slider replaces Max font size. By default a text mark sits diagonally in the middle of every page, and a picture sits upright there. The Preview shows a page with the mark drawn on it, changing as you change the settings, and you can drag the mark on it to put it anywhere. The position grid moves it to any of ${POSITION_COUNT} spots, Tile across the page repeats it in rows, and Pages and layer picks which pages get it and whether it goes over or behind the page's content. Each page is measured on its own, so in a document mixing portrait and landscape sheets every mark lands where it should on its page, and on pages saved with a rotation flag the angle is corrected so the diagonal leans the same way as on upright pages.`,
    `Your browser does the stamping, using pdf-lib, and the PDF and the picture never leave the tab. Western European text, accents like é and ü included, is set in the font you pick, one built into the PDF format. Letters outside that set, such as a Polish Ł, and ${EXTRA_SCRIPTS} text first make the page download the matching Noto typeface, served by pdf.xyz: the font travels to you, the document stays put. ${RTL_REFUSED} stop the run with an error that lists the characters, rather than being stamped with the letters in reverse order. The page takes PDFs of up to ${CEILING_MB} MB each, and a password-protected one has to go through Unlock PDF before it will open here.`,
    `The mark is real text, or an embedded picture, drawn into each page's content: over it by default, or under it with Behind content, where anything opaque on the page covers it. Page order and rotation, the title and author, and fillable form fields with their typed values all come through, and the fields stay editable; a field's own box is drawn above the page, so a filled one can cover part of the mark. The saved copy names pdf.xyz as its producer and creator, and because the saved file is rebuilt around new page content, a digital signature on the original stops validating in the watermarked copy.`,
  ],

  useCases: [
    {
      title: "Flag a working draft",
      body: "Stamp DRAFT in red before a contract or proposal goes round for comments, so nobody files the unsigned version as the final one.",
    },
    {
      title: "Put the recipient's name on their copy",
      body: 'Typing a line such as "Prepared for {name}, do not forward" and ticking One copy per name, then pasting the names one per line, makes a separate copy for each person, every page carrying their name, with two or more copies handed over in one ZIP. A forwarded copy shows at a glance who it was meant for.',
    },
    {
      title: "Brand a report with your logo",
      body: "Drop your logo as a PNG, set it small in the bottom-right corner at low opacity, and every page carries it without covering the text.",
    },
    {
      title: "Share a readable sample",
      body: "A course pack, report or design portfolio can go out marked SAMPLE at low opacity, tiled across each page: prospective buyers can read every page, but a clean copy is not what they receive.",
    },
    {
      title: "Label HR and finance paperwork without handing it over",
      body: "Payslips, offer letters and board packs are files you would rather not upload anywhere. The stamping runs in the tab, so marking them CONFIDENTIAL does not cost you the confidentiality.",
    },
  ],

  steps: [
    {
      title: "Choose your PDF",
      body: 'Drag a PDF onto the dashed box that says "Drop your PDF here, or browse"; clicking its browse link opens a file picker instead, and two or more PDFs open a batch list. When it has been read, the file name, page count and file size appear in a bar above the Watermark section.',
    },
    {
      title: "Type the text or pick a picture",
      body: "In the Watermark section, replace CONFIDENTIAL in the Text field with your own wording, or switch to Image and drop a PNG or JPEG. The Insert buttons add fields that are filled on each page: {page} and {total} become the page's number and the page count, {date} today's date as year-month-day, and {file} the file's name, so the Preview shows the page you are looking at with its own number. Any other word in braces is refused with a note. Tick One copy per name and paste a list of names to get one copy per name, with {name} in the text filled for each; two or more copies come in one ZIP. Add watermark cannot be pressed while the text is empty or holds only spaces, or while no picture is chosen.",
    },
    {
      title: "Set the appearance",
      body: `Under Appearance, drag Opacity for how faint the mark is, Rotation for its angle (positive runs uphill from lower left, negative runs downhill, zero lies flat; it starts at ${DEFAULT_TEXT_ROTATION} for text and at ${DEFAULT_IMAGE_ROTATION} for a picture, and each keeps its own angle) and Max font size in points, the largest size used (a page too small for it gets the largest size that fits). A picture has Image size instead: its width as a share of the page width, also shrunk where it would not fit. For text, pick ${FONT_NAMES_OR}, and Gray, Red, Blue or Custom for any color.`,
    },
    {
      title: "Place it",
      body: `Drag the mark on the Preview to put it anywhere on the page, or move it with the arrow keys from the round handle on it; it is kept whole on the page. Under Placement, click one of the ${POSITION_COUNT} cells to snap it to a corner, an edge or the middle, or tick Tile across the page to repeat the mark in rows; only copies that fit whole on the page are drawn, so a smaller size gives more of them. Tiled text starts at ${TILE_FONT_SIZE} pt, unless you have set Max font size yourself. Tile spacing sets how close the copies sit (${TILE_SPACING_NAMES}) and Tile rows lines them up in ${TILE_ROW_NAMES}. A page holds at most ${MAX_TILES_PER_PAGE} copies: when more would fit, they are spread out evenly over the whole page, so on a large page with a small mark Tight can look the same as Normal. Pages and layer opens two more choices: Selected pages takes a list such as 1-3, 5, and Behind content draws the mark under the page's content instead of over it.`,
    },
    {
      title: "Stamp and download",
      body: "Press Add watermark. The result panel shows how many pages were stamped and the new size; Download watermarked PDF saves a copy with -watermarked added to the name.",
    },
  ],

  faqs: [
    {
      q: "Can I watermark several PDFs at once?",
      a: `Yes. Add two or more PDFs and they open as a batch list, with one watermark for them all: the same text or picture, Opacity, Rotation, position or tiling, and pages. ${WATERMARK_BATCH_PAGES_NOTE} Size, font, color and layer are the single-file defaults, {file} is each file's own name, and One copy per name is in the single-file editor only. Press Watermark with the number of files and each one is stamped in turn, in your browser, with nothing uploaded. Download a file from its row, or press Download all for ${SETTINGS_BATCH_TOOLS["watermark-pdf"].zipName}. ${batchLimitsSentence()}`,
    },
    {
      q: "Can I watermark only some pages, or move the mark off-center?",
      a: "Yes. Open Pages and layer, choose Selected pages and type them as 1-3, 5, or 4- for page 4 to the end; the other pages are left as they were. The position grid puts the mark in a corner, along an edge or in the middle, and Tile across the page repeats it over the whole page. To put it anywhere else, drag it on the Preview. For a line of text along the top or bottom edge, Header & Footer is made for that.",
    },
    {
      q: "What does Behind content do?",
      a: "It draws the mark before the page's own text and pictures, so they sit on top of it and stay fully readable. Anything opaque hides it, though: on a scanned page, which is one picture covering the sheet, or a page with a filled background, the mark disappears. There, keep Over content and lower the Opacity instead.",
    },
    {
      q: "Can someone remove the watermark?",
      a: "Not by switching it off: it is written into the page content, not added as an optional layer or a comment, so a viewer's toggle cannot hide it. But a text mark is selectable text, and an editor that edits page content can delete it or a picture: treat a watermark as a label and a deterrent, not protection.",
    },
    {
      q: "Which languages can the watermark text be in?",
      a: `Plain Western European text, extended Latin, plus ${EXTRA_SCRIPTS}. The Font choice applies to plain Western text; anything beyond it is drawn from a downloaded Noto font in its regular weight, so it is not bold like a Western mark. ${RTL_REFUSED} are refused because lines are set left to right. ${NO_FACE_EXAMPLE} and other scripts with no shipped font are refused too, and one line cannot mix two downloaded faces, such as Bengali with Chinese.`,
    },
    {
      q: "Why is my watermark smaller than I set, or cut off?",
      a: `It should not be cut off. Max font size and Image size are upper limits: on a page too small for the mark at that size, it is drawn at the largest size whose tilted outline spans no more than ${WATERMARK_FIT_PERCENT}% of the visible page, and it is placed on the part of the page a reader sees, including a page trimmed with Crop PDF. Tiled, each copy is held to ${TILE_FIT_PERCENT}% of the page instead, so the rows have room to repeat. The result panel says on how many pages it was shrunk and the smallest size it was drawn at, and warns when text came out under ${MIN_READABLE_WATERMARK_PT} pt, where it may be too small to read; nothing stops the run, so the mark is still drawn at the size that fits. For a larger text mark, shorten the text. The Preview draws the mark at the size it gets on the page shown, shrunk the same way. After a run, Back to adjust brings the options back as you left them with the same file still loaded.`,
    },
  ],

  // Empty until 2026-10-29, when how-to-add-a-watermark-to-a-pdf shipped:
  // until then no guide covered stamping or watermarking.
  relatedGuides: ["how-to-add-a-watermark-to-a-pdf"],
};

export default content;
