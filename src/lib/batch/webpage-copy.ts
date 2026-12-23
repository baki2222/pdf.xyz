import { DEFAULT_RETENTION } from "@/lib/jobs/types";
import { BATCH_LIMITS } from "./limits";
import { ADDRESS_BATCH_TOOLS } from "./tools";
import { workerBatchEachFileSentence } from "./worker-copy";

/**
 * What Webpage to PDF says about a list of addresses (audit
 * webpage-to-pdf#6): the labels the list draws and the sentences its page
 * and guide state, so neither can name a button or a number the tool does
 * not have. Read by the list's own chunk and on the server; the panel, which
 * is first-load, types the opening button's label itself and
 * `webpage-batch.dom.test.tsx` holds the two together.
 */
const { zipName, pdfName } = ADDRESS_BATCH_TOOLS["webpage-to-pdf"];
const MAX = BATCH_LIMITS.workerMaxFiles;

export const ADDRESS_LIST_OPEN = "Add several addresses";
export const ADDRESS_LIST_LABEL = "Web addresses, one per line";
export const ADDRESS_LIST_CLOSE = "Back to one address";
export const ADDRESS_OUTPUT_LABEL = "What to make";
export const ADDRESS_OUTPUTS = [
  { value: "one", label: "One PDF, in this order" },
  { value: "zip", label: "Separate PDFs in a ZIP" },
] as const;
const [ONE, ZIP] = ADDRESS_OUTPUTS.map((o) => o.label);

/** Under the box: what it takes. */
export const ADDRESS_LIST_HINT = `Up to ${MAX} public pages. Paste a list or type them.`;

/** What a list does, in every phase of its run. */
export const ADDRESS_LIST_ACCOUNT = `Our secure server captures the pages one after another, each as a job of its own, and the copy of each result there expires after ${DEFAULT_RETENTION.outputTtlMinutes} minutes. Keep this page open until the last one ends.`;

/** Under the output choice. */
export const ADDRESS_OUTPUT_HINT = {
  one: "Every page gets a bookmark with its title, or its address when it has none. A last page names any address that is missing. The PDFs are joined in your browser.",
  zip: "One PDF for each address, named after the site and path.",
} as const;

/** A retry is a job too: said beside the cost. */
export const ADDRESS_RETRY_COST = "Trying a failed page again uses one more.";

/** The download button of the one PDF. */
export function joinedPdfLabel(joined: number, of: number): string {
  return joined === of
    ? `Download one PDF (${joined} ${joined === 1 ? "page" : "pages"})`
    : `Download one PDF (${joined} of ${of} pages)`;
}

/** Above the finished rows, when the one PDF will not hold every address. */
export function joinedPdfMissing(
  joined: number,
  of: number,
  /** Of the missing, those only counted: past what one list reads. */
  unnamed = 0,
): string {
  const out = of - joined;
  const named = out - unnamed;
  return `The one PDF holds ${joined} of ${of} pages. Its last page names ${
    unnamed > 0
      ? `${named} of the ${out} that are`
      : out === 1
        ? "the one that is"
        : `the ${out} that are`
  } missing.`;
}

/** What the list saves, by the two choices' own names. */
export const ADDRESS_LIST_OUTPUT_SENTENCE = `Choose “${ONE}” for ${pdfName}, with a bookmark for each page, or “${ZIP}” for ${zipName}.`;

/** The joined PDF's last page: its first sentence. */
export function leftOutIntro(joined: number, asked: number): string {
  return `This PDF holds ${joined} of the ${asked} web addresses in the list. These were left out:`;
}

/** The last page's last line, when a very long list was not read to its end. */
export function leftOutUnnamed(more: number): string {
  return `And ${more} more, past what one list reads.`;
}

/** The tool page's and the guide's account of a list. */
export const ADDRESS_LIST_PAGE_SENTENCE = `Press “${ADDRESS_LIST_OPEN}”, or paste a list into the address field, to capture up to ${MAX} pages in one go. Put one address on each line. An entry that is not a public http or https address is named with its line and its reason before anything is sent, and the others stay. The page layout and capture choices apply to all of them. ${ADDRESS_LIST_OUTPUT_SENTENCE}`;

/** What happens when one page of a list fails, and what a list costs. */
export const ADDRESS_LIST_FAILURE_SENTENCE = `The pages are captured one after another. A page that fails is named with its reason and does not stop the others; “Retry failed” tries only the failed ones again, and the one PDF ends with a page that names what is missing. ${workerBatchEachFileSentence("address")}`;
