import type { ToolContent } from "./types";
import { RUNNER_FILE_CEILINGS } from "@/lib/tools/file-ceilings";
import {
  MAX_SCAN_SIDE_PX,
  SCAN_MARGINS,
  SCAN_ORIENTATIONS,
  SCAN_PAGE_SIZES,
} from "@/lib/pdf/scan-to-pdf";
import { SCAN_FORMAT_LIST } from "@/lib/pdf/scan-formats";
import { SCAN_SESSION_LIFETIME_HOURS } from "@/lib/pdf/scan-session-key";
import {
  MAX_SCAN_PAGES,
  SCAN_CEILING_REASON,
  SCAN_DISCARD_LABEL,
  SCAN_PAGES_WARN_AT,
  SCAN_RESTORE_LABEL,
} from "@/components/tools/runner/scan-session-copy";
import {
  CAMERA_CAPTURE_LABEL,
  CAMERA_DONE_LABEL,
} from "@/components/tools/runner/scan-camera-copy";
import {
  CORNERS_APPLY_LABEL,
  CORNERS_LABEL,
  CORNERS_SUGGEST_LABEL,
  CORNERS_WHOLE_LABEL,
} from "@/components/tools/runner/scan-corners-copy";

// The per-photo byte ceiling the scan runner's gate refuses above, read from
// the map that runner uses.
const MAX_MB = Math.round(RUNNER_FILE_CEILINGS.scan / (1024 * 1024));
const LONG_SIDE = MAX_SCAN_SIDE_PX.toLocaleString("en-US");

// The page choices, as the runner labels them.
const orList = (items: readonly string[]) =>
  `${items.slice(0, -1).join(", ")} or ${items.at(-1)}`;
const SIZES = orList(SCAN_PAGE_SIZES.map((s) => s.label));
const FIT = SCAN_PAGE_SIZES.find((s) => s.id === "fit")!.label;
const MARGINS = orList(SCAN_MARGINS.map((m) => m.label));
const NO_MARGIN = SCAN_MARGINS.find((m) => m.id === "none")!.label;
const TURNS = orList(SCAN_ORIENTATIONS.map((o) => o.label));
const AUTO = SCAN_ORIENTATIONS.find((o) => o.id === "auto")!.label;

const content: ToolContent = {
  slug: "scan-to-pdf",

  seoTitle: "Scan to PDF — Phone Camera Scanner, No Upload",

  metaDescription:
    "Photograph paper pages, crop and straighten them, and save one PDF with a Document or Black & white clean-up. Runs in your browser; nothing uploads.",

  intro: [
    `Scan to PDF turns photos of paper into a PDF, one page per photo. On a phone, the Take photo button opens the rear camera directly: snap a page, then press the button again for the next one. On a computer with a webcam, the same button asks your browser for the camera and shows a live view: hold each page up to it and press ${CAMERA_CAPTURE_LABEL}, then ${CAMERA_DONE_LABEL}. If the computer has no camera, or the camera is not allowed, the page says so and offers the file picker instead, and you can always drop photos you already have. There is no app to install: on a phone the page asks the browser for a photo the same way it asks for any file, and the phone's own camera takes it.`,
    `Every step runs in your browser tab, so the photos are not uploaded to pdf.xyz. Each photo is turned upright using the orientation your camera recorded, then scaled so its long side is at most ${LONG_SIDE} pixels, which keeps an A4 page sharp enough to read and print while the file stays small. ${SCAN_FORMAT_LIST} photos are accepted, up to ${MAX_MB} MB each, and one scan holds up to ${MAX_SCAN_PAGES} pages: ${SCAN_CEILING_REASON} From ${SCAN_PAGES_WARN_AT} pages on, the page counts them against that limit. The finished PDF holds the pictures; its text is not selectable or searchable until you run it through OCR.`,
    `A page shot at an angle, or with the desk showing around it, can be put right. ${CORNERS_LABEL} opens the photo with a handle on each corner of the page: set the four handles on the paper's corners and that part becomes the whole page, with its edges straight. The tool suggests where the corners are when it can see a whole light page on a darker surface, and nothing is cropped until you apply it. A photo you do not crop is used as you framed it.`,
    "The clean-up deals with the light: Document lifts shadows and makes the page high-contrast grayscale, and Black & white reduces it to pure black and white pixels, judged against each part of the page's own brightness so a shadow across the paper does not turn grey or black.",
  ],

  useCases: [
    {
      title: "A signed form you need to send back today",
      body: "Someone hands you a paper form, you sign it, and they want a PDF by email. Photograph each page with your phone, pick Black & white so the paper reads as white rather than grey, and send the file from the same phone.",
    },
    {
      title: "Receipts for an expense claim",
      body: "Lay each receipt on a dark table, take one photo per receipt, and save them as one PDF in the order you need. Document keeps faint thermal print readable without throwing away its gray tones.",
    },
    {
      title: "Notes and handouts from a lecture",
      body: "Capture handwritten notes or a printed handout page by page, rotate any shot that came out sideways, and keep the set as a single PDF next to the course's other files.",
    },
    {
      title: "Photos you already took",
      body: "If the pictures are already in your gallery or on your computer, drop them in instead of using the camera. They are cleaned up and laid out exactly as new shots are.",
    },
  ],

  steps: [
    {
      title: "Photograph or add the pages",
      body: `Press “Take photo” to open your phone's camera and take one page; press it again for each next page. On a computer with a webcam it opens a live view instead: press ${CAMERA_CAPTURE_LABEL} for each page, then ${CAMERA_DONE_LABEL}. For photos you already have, drop them on the box or browse for them. ${SCAN_FORMAT_LIST} photos up to ${MAX_MB} MB each are accepted.`,
    },
    {
      title: "Put the pages in order",
      body: "Each photo becomes a page in the Pages list, with a preview of how it will look. Use a page's buttons to rotate it a quarter turn, move it up or down, or remove it.",
    },
    {
      title: "Crop and straighten a page that needs it",
      body: `Press “${CORNERS_LABEL}” on the page. The photo opens large, with a handle on each corner of the page if its edges were found, and at the edges of the photo if not. Drag each handle onto a corner of the paper, or Tab to it and use the arrow keys, then press “${CORNERS_APPLY_LABEL}”. “${CORNERS_WHOLE_LABEL}” goes back to the uncropped photo, and “${CORNERS_SUGGEST_LABEL}”, shown when edges were found, goes back to the suggestion.`,
    },
    {
      title: "Choose the clean-up and page size",
      body: `Under Clean-up pick Original, Document or Black & white for every page; the previews change to match. To give one page a different clean-up, use the list on its tile. Under Page size pick ${SIZES}. Under Margin pick ${MARGINS}. Under Orientation pick ${TURNS}. The photo fills the page inside the margin; with ${NO_MARGIN} it reaches the edge. ${AUTO} turns a page landscape for a wide photo; ${FIT} gives each page the photo's own shape, so orientation does not apply to it.`,
    },
    {
      title: "Create and download the PDF",
      body: "Press “Create PDF”. Each page is prepared in turn on your device, then the result shows how many pages were saved and the file size. Press “Download PDF” to save it.",
    },
  ],

  faqs: [
    {
      q: "Are my photos uploaded anywhere?",
      a: `No. The photos are decoded, cleaned up and saved into the PDF inside your browser tab, and the download is made on your device. The page has to load from pdf.xyz first, but the pictures you take or pick are not sent to us. While you work, the photos are also kept in this browser's own storage on your device, so if the page reloads or the tab closes, it offers to ${SCAN_RESTORE_LABEL.toLowerCase()} them next time; they are deleted once the PDF is made, when you press Clear, or when you choose ${SCAN_DISCARD_LABEL}. A scan left unfinished for more than ${SCAN_SESSION_LIFETIME_HOURS} hours is deleted the next time this page opens, so it is not offered to the next person on a shared computer.`,
    },
    {
      q: "Does it find the edges of the page and straighten it?",
      a: `It suggests them, and you decide. Press “${CORNERS_LABEL}” on a page and the handles start on the page's corners when the photo clearly shows a light page on a darker surface, with all four corners in the picture; otherwise they start at the edges of the photo. A corner outside the photo cannot be set, so take that photo again from further back. Move any that are off and press “${CORNERS_APPLY_LABEL}”: the page inside the handles becomes a flat rectangle, so lines that leaned come out straight. It does not flatten a curled or folded sheet. The page's proportions are worked out for a phone's main camera. With another lens they come out wrong for a page shot at an angle: in our tests at 30 degrees, a 0.5x wide lens made the page about a third too long, and a 2x or 3x zoom about a tenth too short. From straight above, any of these lenses gives the right shape.`,
    },
    {
      q: "What do Document and Black & white do?",
      a: "Document converts the photo to grayscale, lifts the shaded parts of the page and stretches the contrast, so dim paper and paper in a hand's or phone's shadow become white and text becomes dark; the page is stored as a single gray channel. A picture on the page keeps its gray tones, but a plain gray area that runs off the page's edge, such as a gray column or header, can be taken for a shadow and turn white; use Original for such a page. Paper in very deep shadow stays dark. Black & white turns every pixel pure black or pure white, comparing each one with the brightness of the area around it, and stores the page at one bit per pixel, which gives the smallest file. Original keeps the photo's colour.",
    },
    {
      q: "Why did my photo come out sideways?",
      a: "Phones record which way up a photo was taken, and the tool uses that to turn each page upright. Some apps strip that note when they save or share a picture. If a page still looks wrong in its preview, press its rotate button until it is the right way up before you create the PDF.",
    },
    {
      q: "Can I search or copy the text in the scanned PDF?",
      a: "Not on its own. Each page is a picture, so there is no text in the file to search or select. Run the PDF through OCR PDF to add a searchable text layer; that tool sends the file to pdf.xyz's secure server for processing.",
    },
    {
      q: "Can I use it on a computer?",
      a: `Yes. With a webcam, Take photo asks your browser for the camera and shows a live view; each press of ${CAMERA_CAPTURE_LABEL} adds the page in view, and the frames stay in your browser like any photo. Without a camera, or if you do not allow it, the page says so and offers the file picker, and you can drop or browse for photos taken on any device. The clean-up and page options work the same way.`,
    },
  ],

  relatedGuides: ["how-to-scan-documents-to-pdf-with-your-phone"],
};

export default content;
