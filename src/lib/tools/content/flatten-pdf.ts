import type { ToolContent } from "./types";
import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import { RUNNER_FILE_CEILINGS } from "@/lib/tools/file-ceilings";
import { SETTINGS_BATCH_TOOLS, batchLimitsSentence } from "@/lib/batch/tools";
import { FLATTEN_IMAGE_DPI_WORDS } from "@/lib/pdf/flatten-images-options";

// The byte ceiling the flatten runner's file gate (validatePdfFile) refuses
// above, read from the map that runner uses.
const MAX_MB = Math.round(RUNNER_FILE_CEILINGS.flatten / (1024 * 1024));
// Protect PDF (a worker tool) is mentioned in one answer; its download-link
// lifetime comes from the retention policy the worker applies.
const PROTECT_LINK_MINUTES = DEFAULT_RETENTION.outputTtlMinutes;

const content: ToolContent = {
  slug: "flatten-pdf",

  seoTitle: "Flatten PDF Forms — Lock Field Values, No Upload",

  metaDescription:
    "Flatten fillable PDF form fields so typed answers and ticked boxes become fixed page content. Runs in your browser; the PDF is not uploaded.",

  intro: [
    "Flatten PDF turns a fillable form's fields into ordinary page content. Text boxes, checkboxes, radio buttons, dropdowns, list boxes and push buttons stop being interactive, so a recipient can no longer retype, clear or untick an answer in their PDF reader. Signature fields are never flattened: an empty one stays open for signing, and a signed one stays a signature field. What gets drawn is the appearance each field has saved in the file. If the form is flagged for readers to redraw its fields (NeedAppearances), text boxes, dropdowns and list boxes are redrawn from their values first. Otherwise an out-of-date saved appearance is what gets locked in, so open the download and check it. A field with no saved appearance gets a plain one generated, with Western text set in Helvetica and other letters in an embedded Noto font.",
    `It runs in your browser with pdf-lib, with no upload: the PDF you pick is not sent to pdf.xyz. The file gate refuses anything over ${MAX_MB} MB. By default pages are not turned into images: existing content is left alone, and each field's appearance is placed on top at the field's position as a PDF drawing object, scaled and turned the way a reader shows it. A field the form keeps hidden is removed without being drawn, so nothing appears that a reader never showed. A field that cannot be drawn is left exactly as it was and stays interactive, while the rest of the form is still flattened. That covers a field whose box is on no page of the PDF, one with no appearance to draw, and one whose value cannot be redrawn. The result lists each such field by name with the reason, and no field is ever half drawn. The copy downloads with "-flattened" added to its name, or "-resaved" if nothing in it was flattened.`,
    `To make nothing on the pages selectable or editable at all, choose the “Flatten to images” method and a resolution of ${FLATTEN_IMAGE_DPI_WORDS}. Each page is drawn as it shows now, form answers and comments included, and saved as one picture. The copy is a new PDF holding only those pictures: its text cannot be selected, copied or searched, and links, bookmarks, attachments and the document details are left out. A higher resolution keeps small print sharper and makes a larger file. A batch of two or more PDFs flattens form fields; Flatten to images is offered when you open a PDF on its own.`,
    "By default only AcroForm fields are flattened. Tick Also flatten comments and markup to draw highlights, stamps, ink, typed comments and sticky notes into the page as well: each one's saved look is placed where a reader shows it and the comment is removed, so nobody can move or delete it. Links stay clickable, a sticky note keeps its icon but not its text, and a comment with no saved look, or a hidden one, is left as it was and listed. Redaction marks not yet applied, attached files and media are kept and listed too: drawing a pending redaction in would hide the text without removing it, so use Redact PDF for that. Optional-content layers always stay as they are. pdf-lib cannot read Adobe XFA data. A dynamic XFA form, whose content lives only in XFA, is refused before anything is saved. A form that also has AcroForm fields loses its XFA layer, and those fields are flattened. An answer that has to be redrawn (a field with no saved appearance, or a text box, dropdown or list box on a form flagged for redrawing) is drawn with the form's built-in font when it uses only Western European letters. Other letters, such as Bengali, Chinese, Greek or Cyrillic, are drawn with a matching Noto font that your browser downloads from pdf.xyz the first time and saves inside the PDF. A field whose answer no font we ship can draw, such as right-to-left Arabic or Hebrew, or one answer that mixes two of those fonts, such as Bengali with Chinese, is left as it was, still interactive, and listed by name with the reason; the rest of the form is still flattened. Do not flatten a digitally signed PDF that must stay verifiable. Its signature field is kept, but the whole file is rewritten, so the signature will no longer verify.",
  ],

  useCases: [
    {
      title: "Sending back a completed application",
      body: "A filled-in visa, rental or enrolment form still has live fields when you email it. Flattened, it arrives with your answers fixed. Keep the fillable original in case you need to correct and resend it.",
    },
    {
      title: "Locking the answers before you sign",
      body: "Sign PDF draws your signature onto the page and leaves form fields alone, so the form's answers stay editable in a PDF reader. Flatten the completed form first, then sign the flattened copy: the signature is drawn last, on top, and no field appearance can end up covering it.",
    },
    {
      title: "Before merging filled copies of a form",
      body: "Merge PDF copies each file's pages but not its form, so how leftover fields behave in the merged file is up to the reader. Flatten each filled copy first and the answers travel as page content.",
    },
    {
      title: "Flatten a stack of returned forms",
      body: `Add two or more PDFs and they open as a batch list. Press Flatten with the number of files, and each form is flattened in turn, in your browser, with nothing uploaded; each row says how many fields were flattened, and a file with no fillable fields is re-saved and named with "-resaved". Download a file from its row, or press “Download all” for ${SETTINGS_BATCH_TOOLS["flatten-pdf"].zipName}. ${batchLimitsSentence()} An encrypted file fails on its own row, and a digitally signed one is held out of the download until you choose to include it.`,
    },
  ],

  steps: [
    {
      title: "Add the filled-in form",
      body: `Release the completed form over the box marked "Drop your PDF here, or browse"; clicking anywhere inside that box opens your file picker. It takes forms of up to ${MAX_MB} MB each; add two or more to flatten them as a batch. Encrypted PDFs are turned away, even one that opens freely but restricts editing, with an error note telling you to unlock it first.`,
    },
    {
      title: "Check the detected fields",
      body: 'The "Detected form fields" panel reports how many fillable fields the document has, and warns you before you run anything if it finds none. It also counts comments and markup, such as highlights, stamps and ink. To draw those into the page too, tick "Also flatten comments and markup".',
    },
    {
      title: "Choose how to flatten",
      body: `Under “Method”, keep “Flatten form fields” to lock the answers and keep the page text selectable, or choose “Flatten to images” and a resolution of ${FLATTEN_IMAGE_DPI_WORDS} to turn every page into one picture.`,
    },
    {
      title: "Flatten the fields",
      body: 'Press "Flatten form fields", or "Flatten fields and markup" with the comments box ticked ("Flatten comments and markup" when there are no fields). The button reads "Flattening…" while pdf-lib draws them onto their pages and removes them. If there is nothing to draw, the button reads "Re-save PDF" instead. With “Flatten to images” chosen, the button reads "Flatten to images".',
    },
    {
      title: "Download the locked copy",
      body: 'The result, titled "Form fields flattened", shows how many fields were flattened and the new file size. If some fields were left alone, it reads like "Flattened 3 of 4 form fields" and lists them under "Left as-is, still interactive" with the reason for each. Press "Download flattened PDF" to save it with "-flattened" in the name. With comments and markup flattened too, the result is titled "Flattened" and counts them as well. If nothing was flattened, the result is titled "PDF re-saved", the button reads "Download PDF", and the copy is named with "-resaved" instead.',
    },
  ],

  faqs: [
    {
      q: "Is my PDF uploaded when I flatten it?",
      a: "No. Reading the form, flattening it and saving the new file all happen in your browser tab. The page has to load from pdf.xyz first, but the document you choose stays on your device.",
    },
    {
      q: "Can someone still change the answers after flattening?",
      a: `Not through the fields that were flattened: they are removed from the form. Signature fields are kept, and any field the result lists under "Left as-is, still interactive" is still live. It is not a lock on the file, though, and a full PDF editor can still alter page content. With “Flatten to images” each page is a single picture, so there is no text or field left to edit, though a picture editor can still paint over it. To make the copy open only with a password, use Protect PDF next. Unlike this tool it does not stay in your browser: Protect PDF encrypts on pdf.xyz's secure server, reached over TLS, which deletes the uploaded input when the job finishes; the protected copy's link lasts ${PROTECT_LINK_MINUTES} minutes.`,
    },
    {
      q: "Does it flatten comments, annotations and layers too?",
      a: "Comments and markup, yes, if you tick Also flatten comments and markup; layers, no. Without it, only fillable AcroForm fields are flattened, and sticky notes, highlights, ink and stamps stay in the file as annotations. With it, each comment, highlight, stamp, ink drawing, shape and sticky note that has a saved look is drawn into the page and removed, so it can no longer be moved or deleted. Links stay clickable, and a sticky note keeps its icon but not its text. One with no saved look, or a hidden one, is left as it was and listed in the result. Redaction marks not yet applied, attached files and media are kept and listed as well, because drawing them in would lose what they hold; a pending redaction drawn in would only cover the text, so use Redact PDF to remove it. Optional-content layers always stay. To delete comments, highlights and other annotations instead, without drawing anything, use Remove Annotations.",
    },
    {
      q: 'Why does it say "No fillable AcroForm fields were detected"?',
      a: "The form may only look fillable: lines and boxes printed on the page, or a scan, have no fields behind them. Running the tool anyway just re-saves the file; Edit PDF can place your answers as text on such a page instead. A PDF whose only fields are signature fields gets this note too, because signature fields are left as they are. A dynamic XFA form, whose fields exist only in Adobe's XFA layer, shows a different note. It is refused before anything is saved, with advice to open it in Adobe Acrobat Reader and print it to PDF.",
    },
    {
      q: "Can it flatten a form with answers in Bengali, Chinese or Arabic?",
      a: "Bengali and Chinese, yes; right-to-left Arabic and Hebrew are left live. An answer whose saved appearance is drawn as it is flattens in any script, as long as the filling app drew it. An answer that has to be redrawn, because the field has no saved appearance or the form asks its reader to redraw fields (NeedAppearances), is drawn with the form's built-in font when it uses only Western European letters. Otherwise it is drawn with a Noto font for its script, downloaded from pdf.xyz the first time and saved inside the PDF: Latin with other accents, Greek, Cyrillic, Devanagari, Bengali, Chinese, Japanese and Korean. In scripts that join letters, such as Bengali and Devanagari, some joined letters may be drawn with a mark slightly out of place. A field we cannot draw, such as Arabic or Hebrew text, a script with no shipped font, or one answer that mixes two of those fonts, is left as it was, still interactive, and the result lists it by name with the reason. When a list box is redrawn, every option counts, because its redrawn appearance lists them all.",
    },
    {
      q: "Can I fill in the form and flatten it in one go?",
      a: 'Yes, if you fill it on pdf.xyz: Fill Forms has a "Flatten after filling" checkbox. If a form cannot be flattened there, the result is titled "Form filled — not flattened" and you get the filled copy with live fields. Bring that copy here: Flatten PDF handles one field at a time, so it can often flatten that copy, leaving any field it cannot draw live and listed. Use Flatten PDF for a form completed in another app too.',
    },
  ],

  relatedGuides: ["how-to-fill-out-a-pdf-form"],
};

export default content;
