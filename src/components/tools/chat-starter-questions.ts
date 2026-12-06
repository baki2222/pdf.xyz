/**
 * Starter questions for Chat with PDF (audit chat-with-pdf#6, 2026-12-06).
 *
 * Shown as buttons under an empty question box before the first question.
 * A click only puts the words in the box (`setQuestion`): nothing is sent,
 * nothing is counted against the allowance and no answer is asked for until
 * the reader presses "Ask the PDF" — exactly as if they had typed it. The
 * panel test pins both halves: no request on click, and the request after
 * Ask is the same one a typed question makes.
 *
 * Plain, general questions that make sense for almost any document, so none
 * of them promises something about a particular file.
 *
 * No starter asks for a summary (review 2026-12-06). The first version
 * offered "Summarize this document", but Chat with PDF answers from the
 * pages whose words match the question, and a summary request has almost
 * no words of the document in it, so on a long file the "summary" covered
 * only the pages picked or the opening ones (under a partial-read notice).
 * Summarize PDF reads the whole file for that.
 * `chat-with-pdf-worker-panel.test.tsx` holds the rule.
 */
export const CHAT_STARTER_QUESTIONS = [
  "Who is named in this document?",
  "List the key dates and amounts",
  "What are the main points?",
  "What does this document ask me to do?",
] as const;
