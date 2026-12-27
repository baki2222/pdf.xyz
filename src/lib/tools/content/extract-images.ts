import type { ToolContent } from "./types";
import { GRANT_PERMISSION_NAME } from "@/lib/pdf/restricted-grant-names";
import { modeUploadsFiles } from "@/lib/tools/processing-split";
import { capabilityForMode } from "@/lib/jobs/capabilities";
import { getToolBySlug } from "@/lib/tools";
import { toolFileCeiling, toolFileCeilingMb } from "@/lib/tools/file-ceilings";
import { outputName } from "@/lib/pdf/files";
import {
  IMAGE_BATCH_FOLDERS,
  IMAGE_BATCH_TOOLS,
  batchLimitsSentence,
} from "@/lib/batch/tools";

/*
 * Every behavioural claim below was read from the code on 2026-09-27:
 *  - extractor: src/lib/pdf/extract-images.ts. walk() reads each page's
 *    /Resources /XObject and recurses into Form XObjects; /Pattern resources
 *    and annotation appearance streams are not walked. Content streams are
 *    scanned only for inline BI/ID/EI images (scanContent), each reported as
 *    skipped; no drawing operator is applied, so no clipping, rotation or
 *    flip the page applies reaches the saved file. Dedupe is by indirect-object
 *    tag, so a reused image is emitted once, on the first page it is met.
 *    handleImage: DCTDecode is copied verbatim whatever its colour space
 *    (jpegColorLabel labels CMYK JPEGs, it does not skip them) and the /Decode
 *    check sits BELOW the DCT branch, so a JPEG's /Decode is neither skipped
 *    nor applied; pixel images are extracted as 8-bit RGB/gray, 1-bit gray,
 *    or an Indexed palette over RGB/gray at 1/2/4/8 bits (expandPalette), and
 *    written by encodePng with IHDR/IDAT/IEND only — stored (uncompressed)
 *    DEFLATE, no iCCP. Transparency: readTransparency turns an /SMask, a
 *    colour-key /Mask array or a stencil /Mask stream into the PNG's alpha
 *    (rgba8/ga8); a masked JPEG, and a mask it cannot apply (/Matte, a size
 *    mismatch, an unread filter, a custom /Decode, an unread depth), comes
 *    out opaque with a noTransparency note the runner lists under "saved with
 *    a caveat". Skipped: JPXDecode, CCITTFaxDecode, JBIG2Decode, other
 *    filters, /ImageMask stencils, custom /Decode arrays on pixel images,
 *    CMYK, Lab, Separation, DeviceN and palettes over them, other bit depths,
 *    inline images, oversized or undecodable streams.
 *    SUPERSEDED 2026-11-06 (audit #44), history kept above: a JPEG's
 *    /Decode is still neither applied nor skipped, but one whose /Decode is
 *    not [0 1] per channel now carries a note (jpegDecodeNote): "Saved as
 *    stored, with its colours inverted" when every pair is [1 0], and a
 *    general "a /Decode array that changes its colours" note otherwise —
 *    except a CMYK JPEG with Adobe's APP14 marker and every pair inverted,
 *    the usual compensation for Photoshop's inverted CMYK. The pixel ceiling
 *    (MAX_DECODED_PIXELS) moved below the DCT branch at the same time: it
 *    guards decoding, and a JPEG is never decoded, so a JPEG over it is saved
 *    instead of skipped as "too large".
 *    History: on 2026-09-27 this bullet said "no alpha, /SMask never read"
 *    and listed Indexed and inline images as unscanned or skipped. That was
 *    true of the extractor it was read from and false from 8e398575 on, and
 *    the page kept saying it; tool-faq-substance now builds each case.
 *    SUPERSEDED 2026-12-23 (audit extract-images#1): JPXDecode, CCITTFaxDecode,
 *    JBIG2Decode and CMYK samples are no longer skipped. pdf.js decodes each,
 *    alone (extract-images-decode.ts), and it is saved as a PNG; RGB and gray
 *    samples are read at 1, 2, 4, 8 and 16 bits, 16 as a 16-bit PNG. CMYK
 *    becomes RGB, JPEG 2000 over 8 bits is cut to 8, and one past the
 *    browser's canvas limit comes out smaller: each carries a note. Proven on
 *    exact pixels in extract-images-decode.test.ts and through the served
 *    page in e2e/extract-images-codecs.spec.ts. Still skipped: /ImageMask
 *    stencils (some scanners store a page that way), Lab, Separation,
 *    DeviceN, palettes over them or over CMYK, inline images, damaged data.
 *    CORRECTED the same day: "damaged data" is skipped only when nothing
 *    decodes. A 1240 x 1754 Group 4 page with two bad bytes in the middle came
 *    out with 729,451 wrong pixels and no signal from pdf.js, and JPEG 2000
 *    and JBIG2 did the same. Only a missing Group 4 end marker can be seen,
 *    and it is noted. Lab, Separation, DeviceN and the palettes are skipped as
 *    plain samples only: a JPEG 2000 or fax picture in one is converted to
 *    RGB with a note. pdf.js or a decoder that does not load costs only the
 *    images that need it (extract-images-offline.test.ts). A JPEG 2000 picture
 *    in CalRGB or CalGray is converted as well, and noted.
 *    Names are page-<p>-image-<n>.<ext>, both zero-padded to one width across
 *    the whole run, so they sort in page order. No literal example is quoted
 *    here: the pad width is a literal inside the extractor, not an exported
 *    constant, so a typed example could not follow it.
 *  - runner: src/components/tools/runner/extract-images-runner.tsx — Dropzone
 *    "Drop your PDF here, or browse", "Extract images" / "Scanning for
 *    images…", "Download ZIP (N images)" or "Download image", "Scan again"
 *    (returns to the Extract images screen with the file still loaded),
 *    "Start over", a download button per preview, a capped preview grid with
 *    a "Showing the first … previews" note, SkippedNote grouped by reason with
 *    a count and no page numbers, and the amber "No extractable images found"
 *    panel. The ZIP is built with DEFLATE; the summary's size total is the sum
 *    of the extracted files, before zipping. ZIP name:
 *    outputName(file, "images", "zip").
 *  - loader: use-single-pdf.ts validatePdfFile (the runner's ceiling, read
 *    here through toolFileCeiling so the registry decides which one; its
 *    refusal says "too large for in-browser processing") and
 *    getPageRotations -> loadPdf, which refuses any file with an /Encrypt
 *    entry (pdf-lib throws without ignoreEncryption) with "This PDF is
 *    password-protected. Unlock it first, then try again."
 *    AMENDED 2026-11-08 (audit extract-images#3): the runner passes
 *    `openProtected`, so a file that opens without a password is decrypted
 *    in the browser and read when its author grants copying (/P bit 5);
 *    withheld, `RestrictedGrantRefusal` names the permission
 *    (extract-images-restricted.test.tsx reads the extracted PNG back);
 *  - unlock-pdf is processing "server" in the catalogue, and its panel sends
 *    the password to the worker with the file; both are asserted below.
 *  - relatedGuides was empty until 2026-10-29: no guide mentioned
 *    extracting images before how-to-extract-images-from-a-pdf.
 */
const tool = getToolBySlug("extract-images");
if (!tool || modeUploadsFiles(tool.processing)) {
  throw new Error(
    "extract-images content says the file is not uploaded, but the tool is not processing 'client'",
  );
}
const ceiling = toolFileCeiling(tool);
const maxMb = toolFileCeilingMb(tool);
if (ceiling.tier !== "in-browser" || maxMb === null) {
  throw new Error(
    "extract-images content says the file stays in the browser, but no in-browser ceiling was found",
  );
}
const unlockTool = getToolBySlug("unlock-pdf");
if (
  !unlockTool ||
  capabilityForMode(unlockTool.processing) !== "secure-worker"
) {
  throw new Error(
    "extract-images content says Unlock PDF uploads the file, but unlock-pdf is not processing 'server'",
  );
}
const zipExample = outputName("catalogue.pdf", "images", "zip");

const content: ToolContent = {
  slug: "extract-images",

  seoTitle: "Extract Images from PDF at Original Resolution",

  metaDescription:
    "Pull the embedded images out of a PDF at native resolution: JPEGs saved byte for byte, scans and other images as PNGs. Runs in your browser, with no upload.",

  intro: [
    "A picture inside a PDF is usually stored as its own image object, at whatever resolution it had when the document was made. This tool reads those objects directly instead of photographing the page, so a product shot, a scanned photo or a chart that was placed as a picture comes back at its real pixel dimensions, with no surrounding text, margins or page background. It runs in your browser: the PDF is read on your device and is not uploaded.",
    "What you get depends on how each image was stored. JPEG images, CMYK JPEGs and very large scans included, are written out byte-for-byte as .jpg files; one the PDF draws with its colours inverted is still saved as stored, with a note that the file looks like a negative of the page. Raw RGB, grayscale or black-and-white pixels, up to 16 bits per channel, are rebuilt as lossless PNGs at native size, and so are palette (indexed) images over RGB or gray, expanded from their palette. JPEG 2000 pictures and the black-and-white fax formats scanners use (CCITT and JBIG2) are decoded and saved as PNGs, and so are CMYK pixel images, converted to RGB. A JPEG 2000 or fax picture in a spot colour or Lab is converted to RGB too, with a note. Nested form objects are searched too, and a picture reused on several pages is saved once, under the first page it appears on.",
    `Some kinds of image are not recovered yet: spot-colour and Lab images stored as plain pixels, palette (indexed) images built on them or on CMYK, stencil masks painted on their own (some scanners store a black-and-white page that way), RGB, gray and palette images with a custom decode array, and images written inline in a page's drawing instructions. An image that cannot be decoded is not saved either. Each one is counted as skipped under its reason rather than guessed at. A damaged scan can still decode with part of the picture wrong or missing: fax data that looks cut off carries a note, and other damage may give no warning, so look at each page of a scan that matters. Files up to ${maxMb} MB are accepted. A PDF that needs a password to open is refused until you type a password in the field under the message: its owner password, or the password that opens it when its author allows copying its content. One that opens without a password but whose author restricted it is read when its author allows copying its content, or with its owner password.`,
  ],

  useCases: [
    {
      title: "Reuse photos from a brochure or catalogue",
      body: "Take the product or location photos out of a marketing PDF for a website or slide, without cropping screenshots.",
    },
    {
      title: "Recover figures from a report or paper",
      body: "Save charts, micrographs or diagrams that were placed as raster images, each as a separate file whose name gives its page and its order on that page, zero-padded so the files list in page order.",
    },
    {
      title: "Spot the oversized photos before compressing",
      body: "Each preview is labelled with its pixel width and height, which you can set against the size the photo is printed at to find the ones carrying far more pixels than they need. The size total adds up the extracted files before zipping, and PNGs are written uncompressed, so it can exceed the PDF itself.",
    },
    {
      title: "Pull the images out of a stack of PDFs",
      body: `Add two or more PDFs and they open as a batch list. Press the button that reads Extract from and the number of files: every image of each file is pulled out in turn, in your browser, and nothing is uploaded; a file with no images says so on its row. Download a file's images from its row, or press “Download all” for ${IMAGE_BATCH_TOOLS["extract-images"].zipName}. ${IMAGE_BATCH_FOLDERS} ${batchLimitsSentence("extract-images")} A file whose author restricted it fails on its own row in a batch; opened on its own, it is read when its author allows copying, or with its owner password.`,
    },
    {
      title: "Pull photos out of a photo-book or portfolio export",
      body: "If a design app exported the gallery with JPEG images, those JPEGs come back exactly as the export wrote them, so nothing is compressed a second time.",
    },
  ],

  steps: [
    {
      title: "Pick the PDF to scan",
      body: `Drop the PDF where it says Drop your PDF here, or click browse to choose it; two or more open a batch list instead. Each must be ${maxMb} MB or smaller. Once it is read, its name, page count and size appear at the top.`,
    },
    {
      title: "Click Extract images",
      body: "The button changes to Scanning for images… while each page's image objects are read in your browser. The first JPEG 2000, fax-style or CMYK image also fetches a decoder from our site; if that fails, the other images still come out and the skipped list says to check your connection. The PDF does not leave your device.",
    },
    {
      title: "Review the previews and the skipped list",
      body: "A grid shows each image's width, height and format; a long result draws only the first previews, with a note that the ZIP of several images holds them all. A skipped box lists each reason with a count. If nothing could be extracted, you see No extractable images found instead.",
    },
    {
      title: "Download what you need",
      body: `When more than one image was found, use Download ZIP for all of them in one archive, named like ${zipExample}; Download image appears when only one was found. Each preview also has its own download button. Scan again returns to the Extract images button with the same file, and Start over lets you pick a different PDF.`,
    },
  ],

  faqs: [
    {
      q: "What is the difference between Extract Images and PDF to JPG?",
      a: "Extract Images saves the pictures embedded in the PDF as they were stored, at their own resolution, with no page around them. PDF to JPG and PDF to PNG render whole pages, text and all, as images. Use those when you need a picture of the page, or when this tool reports an image as skipped.",
    },
    {
      q: "Will the images keep their original quality?",
      a: "The pixels do. Embedded JPEGs are copied byte for byte, and RGB, grayscale and black-and-white images become lossless PNGs at native size. A few change on the way, and the results name each one: a CMYK pixel image is converted to RGB, and so is a JPEG 2000 or fax picture in CMYK, a spot colour, Lab or CalRGB, so its colours can look different from print; a JPEG 2000 picture in CalGray is converted to plain gray; a JPEG 2000 image with more than 8 bits per channel is saved at 8; and a JPEG 2000 image too large for your browser to decode whole is saved smaller, with both sizes given. A picture that comes out in a single colour carries a note too, because damaged fax data can decode to a plain white page. A colour profile the PDF assigns to an image is not written into the saved file (a JPEG keeps only what its own bytes contain), so colours can look different in profile-aware apps. The page's drawing instructions are not applied either: an image the page crops, rotates or flips is saved whole, in the orientation it was stored. If the author shrank an image before making the PDF, that smaller version is all the file holds.",
    },
    {
      q: "Why were no images found at all?",
      a: "The pages may hold only text and vector drawings. To save a drawing or a logo as lines, use PDF to SVG. Images used as fill patterns or inside annotations such as stamps are not scanned and are not listed. Images written inline in a page's drawing instructions are found but not extracted: they appear in the skipped list with that reason.",
    },
    {
      q: "Is transparency kept on logos and cut-out images?",
      a: "For PNGs, yes. When a PDF stores transparency as a separate mask beside a pixel image (a soft mask, a colour-key mask or a stencil mask), that mask becomes the PNG's alpha channel, so a cut-out logo comes out cut out. A JPEG is saved byte-for-byte and cannot carry a mask, so a masked JPEG comes out on a solid background. A few masks also cannot be applied, such as a pre-blended one or one of a different size. The results list every image saved without its transparency and say why.",
    },
    {
      q: "Does my PDF get uploaded?",
      a: `No. The file is read, the images are rebuilt and, when there is more than one, the ZIP is assembled in your browser. The whole PDF is held in your browser's memory while you work, and a file over ${maxMb} MB is turned away as too large for in-browser processing.`,
    },
    {
      q: "Can I extract images from a password-protected PDF?",
      a: `A PDF that needs a password to open is refused as password-protected, with an Owner password field under the message: its owner password opens it here, and so does the password that opens it when its author allows copying its content; either is checked in your browser and never uploaded. Unlock PDF can take the password off instead, but it runs on pdf.xyz's server, so there the file and the password are uploaded. A PDF that anyone can open but whose author restricted it opens here when its author allows copying its content (the ${GRANT_PERMISSION_NAME.copy} permission): its images are read from it in your browser, and the PDF itself is not changed. When the author withholds that permission, the page says so in place of Extract images, and the owner (permissions) password that set the restrictions, typed in the field below it, lifts them here; the PDF itself is still not changed.`,
    },
  ],

  relatedGuides: ["how-to-extract-images-from-a-pdf"],
};

export default content;
