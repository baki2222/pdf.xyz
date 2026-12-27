/**
 * What a visitor reads when Ghostscript's copy lacked a picture and Compress
 * PDF gave the lossless file instead (`@/lib/workers/page-pictures/after-ghostscript`), and what
 * a refusal and the pages say of that check. Feature-scoped: the panel, the
 * batch, the two engines and the tools' content read it.
 */

/** Beside the size of a file that did get smaller. */
export const PICTURES_KEPT_NOTE =
  "Compressing the images would have lost a picture from this PDF, so every picture was left as it was. Only what can be packed without loss got smaller.";

/** Instead of "already efficient" when it did not. */
export const PICTURES_KEPT_UNCHANGED =
  "Compressing the images would have lost a picture from this PDF, so your original came back unchanged.";

/** After either tool's refusal. Print writes a new PDF with a whole picture in it. */
export const PICTURE_LOST_ADVICE =
  "The picture may be damaged or stored in an unusual way. Your original file is unchanged. Opening it and saving it with Print, Save as PDF may give a copy that works.";

/** Compress PDF's FAQ, after the page count. */
export const COMPRESS_PICTURES_SENTENCE =
  "If Ghostscript reports trouble with a picture, our server also draws pages of both files at a small size and looks for a picture that went missing. If it finds one, you get a lossless copy with every picture as it was. With Grayscale, or when no such copy can be made, you get an error and no file. It does not judge how sharp the images look, so open the result before deleting your original.";

/** The guide on reaching a file size: a run that stops before its last step. */
export const TARGET_PICTURES_SENTENCE =
  "It also stops, and tries no lower setting, when it sees that a step lost a picture. You then get the smallest file it made before that step, or a lossless copy if there is none.";

/** PDF to PDF/A's step about the result. */
export const PDFA_PICTURES_SENTENCE =
  "If our server sees that the copy lacks a picture your PDF shows, it returns no file and names the page.";
