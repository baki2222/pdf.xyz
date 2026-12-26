import type { ToolContent } from "./types";
import {
  HANDWRITING_STYLES,
  SIGNATURE_STYLE_LABEL,
} from "@/lib/pdf/offered-kinds";
import { MAX_SAVED_SIGNATURES } from "@/lib/pdf/editor/saved-signatures";
import { SIGNATURE_INKS } from "@/lib/pdf/editor/signature-ink";
import { SIGNATURE_MAX_EDGE } from "@/lib/pdf/signature-image";
import { DEFAULT_SIGNATURE_STYLE } from "@/lib/pdf/signature-style";

/*
 * Signature Maker (2026-12-26, audit catalogue-missing-tools#11) mounts Sign
 * PDF's signature panel (`editor/signature-panel.tsx`, its `maker` side) with
 * no PDF. What each sentence rests on:
 *  - draw: `signature-pad.tsx`: Undo, Clear, a mouse, a pen or a finger, and
 *    the ink swatches (SIGNATURE_INKS, black first);
 *  - type: SIGNATURE_STYLES, the handwriting faces the signed PDF embeds;
 *    Script and Print are the browser's own;
 *  - photo: `prepareSignatureBitmap` crops to the ink and keys the paper out
 *    unless "Remove paper background" is unticked, then the file is a JPEG;
 *  - the file: `signature-download.ts`; its longer side is at most
 *    SIGNATURE_MAX_EDGE. The pixels are read in a real browser by
 *    e2e/signature-maker.spec.ts and e2e/signature-maker.mobile.spec.ts;
 *  - legal weight: what Sign PDF's page says, and no more.
 */
const inks = new Intl.ListFormat("en", { type: "disjunction" }).format(
  SIGNATURE_INKS.map((i) => i.label.toLowerCase()),
);
const handwriting = new Intl.ListFormat("en", { type: "disjunction" }).format(
  HANDWRITING_STYLES.map((s) => SIGNATURE_STYLE_LABEL[s]),
);
const defaultStyle = SIGNATURE_STYLE_LABEL[DEFAULT_SIGNATURE_STYLE];
const script = SIGNATURE_STYLE_LABEL.signature;
const print = SIGNATURE_STYLE_LABEL.print;
const maxEdge = SIGNATURE_MAX_EDGE.toLocaleString("en-US");

const content: ToolContent = {
  slug: "signature-maker",

  seoTitle: "Signature Maker: Transparent PNG, No PDF Needed",

  metaDescription:
    "Make your signature online: draw it, type it in a handwriting font or use a photo of it, then download a PNG with a transparent background. No upload.",

  intro: [
    "Signature Maker makes a picture of your signature. You do not need a PDF or any other file. Draw your signature with a mouse, a pen or your finger, type your name in a handwriting font, or use a photo or scan of the signature you write on paper.",
    `The picture is a PNG with a transparent background: only the ink is in it, so no white box covers the page behind it. It is cropped to the ink, and its longer side is ${maxEdge} pixels at most.`,
    "The picture is made in this browser tab, and your signature is not sent to pdf.xyz. It is a picture of a signature: it has no certificate, and it does not show who used it or when.",
  ],

  useCases: [
    {
      title: "A letter or form in Word or Google Docs",
      body: "Insert the PNG as a picture above your printed name. The line under it still shows, because the background is transparent.",
    },
    {
      title: "The end of an email",
      body: "Add the picture to your email signature, under your name.",
    },
    {
      title: "Signing PDFs again and again",
      body: "Tick Save for next time, and the same signature is ready in Sign PDF in this browser.",
    },
    {
      title: "A signature you only have on paper",
      body: "Write it in dark ink on plain white paper and take a photo. The paper around the ink is taken away.",
    },
  ],

  steps: [
    {
      title: "Type, draw or use a photo",
      body: `Type opens first: write your name and pick a style. ${defaultStyle} is picked until you change it. To write by hand, choose Draw and sign on the pad. Undo takes back the last stroke, and Clear starts again. To use a photo or scan, choose the third tab and pick a PNG, JPEG or WebP, or press Take a photo on a phone or tablet. With a keyboard only, stay on Type: drawing needs a mouse, a pen or a finger.`,
    },
    {
      title: "Choose the ink",
      body: `For a drawn or typed signature, pick ${inks}. You can change it after you draw. A photo keeps the ink it has.`,
    },
    {
      title: "Download the PNG",
      body: "Press Download as PNG. The file is called signature.png, and the page then shows the picture and its size in pixels. Press Back to adjust to change something, or Start over for a new one.",
    },
  ],

  faqs: [
    {
      q: "Is the background really transparent?",
      a: "Yes, for a drawn or typed signature, and for a photo while Remove paper background is ticked. If you untick it, the paper stays in the picture and the button reads Download as JPEG. The preview here has a white background so that dark ink is easy to see. That white is not in the PNG.",
    },
    {
      q: "Which handwriting fonts can I use?",
      a: `${handwriting}, the same ones Sign PDF has. There are two more styles: ${script}, a slanted serif, and ${print}, which is plain. For those two the picture uses your browser's own version of the font. If a handwriting font does not have a letter of your name, the page says which letter, and the name is set in the ${script} style.`,
    },
    {
      q: "How large is the picture?",
      a: `Its longer side is ${maxEdge} pixels at most, on a phone and on a computer. A small drawing or a small photo gives a smaller picture, because it is never enlarged. A short typed name gives a smaller picture too. For a sharp result, write large on the pad.`,
    },
    {
      q: "Is my signature uploaded or kept?",
      a: `It is not uploaded. It is kept only if you tick Save for next time, and then only in this browser on this device. Up to ${MAX_SAVED_SIGNATURES} signatures are kept. They are listed here and in Sign PDF, each with a button to delete it. If you share the computer, do not tick it: anyone who opens this browser can use a saved signature.`,
    },
    {
      q: "How do I put the signature on a PDF?",
      a: "Open Sign PDF, add the PDF, and pick your saved signature or choose Upload and pick signature.png. Then click where it goes on the page.",
    },
    {
      q: "Is this a digital signature?",
      a: "No. It is a picture of your signature, with no certificate and no seal that shows later changes. If someone asks for a certificate-based digital signature, this does not make one.",
    },
  ],

  relatedGuides: ["how-to-make-an-electronic-signature"],
};

export default content;
