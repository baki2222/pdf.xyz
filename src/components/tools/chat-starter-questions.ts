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
 *
 * Nor in other words (verify 2026-12-06): "What are the main points?" asked
 * for the same overview and passed a rule that banned the word "summary", as
 * did "What does this document ask me to do?". So the rule is now the
 * property, not the words: each starter names a thing that sits on
 * particular pages (a name, a date, an amount, a deadline, something to sign
 * or pay), and `chat-with-pdf-worker-panel.test.tsx` checks each one, with
 * overview requests as the positive control.
 */
export const CHAT_STARTER_QUESTIONS = [
  "Who is named in this document?",
  "List the key dates and amounts",
  "Is there a deadline or due date?",
  "Is there anything I need to sign or pay?",
] as const;
