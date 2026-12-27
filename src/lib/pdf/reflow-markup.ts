/**
 * The only place PDF to HTML and PDF to EPUB turn a document's text into
 * markup, so there is one escape to trust. Everything it writes is
 * well-formed XML as well as HTML: the EPUB needs it, and a test can parse
 * the HTML with an XML parser and see every tag this file did not write.
 */
import {
  isPageStart,
  pageAnchor,
  type Inline,
  type ReflowBlock,
  type ReflowDocument,
  type TextRun,
} from "./reflow-document";
import {
  isFromTheLeft,
  numbersApart,
  readsFromTheRight,
} from "./reflow-direction";

/** A character XML allows; the others cannot be written in any form. */
function allowed(code: number): boolean {
  return (
    code === 0x09 ||
    code === 0x0a ||
    (code >= 0x20 && code < 0x7f) ||
    (code >= 0xa0 && code <= 0xd7ff) ||
    (code >= 0xe000 && code < 0xfffe) ||
    code > 0xffff
  );
}

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Document text as text: in an element, or in a quoted attribute. */
export function escapeText(text: string): string {
  let out = "";
  for (const ch of text) {
    if (allowed(ch.codePointAt(0)!)) out += ESCAPES[ch] ?? ch;
  }
  return out;
}

export interface MarkupWriter {
  /** Where a place inside the document is, as an href. */
  hrefOf: (place: string) => string;
  /** The markup for the start of a page, with its id. */
  pageStart: (page: number, id: string) => string;
  /** A picture's address. */
  sourceOf: (block: ReflowBlock & { kind: "picture" }) => string;
}

/** Writes blocks as markup; `write` pushes strings, so a big file never is one. */
export function markupOf(
  document: ReflowDocument,
  blocks: readonly ReflowBlock[],
  { hrefOf, pageStart, sourceOf }: MarkupWriter,
  write: (markup: string) => void,
): void {
  const text = (run: TextRun, right: boolean) => {
    let out = right
      ? numbersApart(run.text)
          .map(({ text, keep }) =>
            keep
              ? `<bdi dir="ltr">${escapeText(text)}</bdi>`
              : escapeText(text),
          )
          .join("")
      : escapeText(run.text);
    if (run.italic) out = `<em>${out}</em>`;
    if (run.bold) out = `<strong>${out}</strong>`;
    return out;
  };
  const linkOf = (run: Inline | undefined) =>
    run && !isPageStart(run) ? (run.href ?? run.place) : undefined;
  const plain = (inline: readonly Inline[]) =>
    inline.map((r) => (isPageStart(r) ? "" : r.text)).join("");
  const isRight = (inline: readonly Inline[]) =>
    readsFromTheRight(plain(inline), document.fromTheRight);
  const words = (inline: readonly Inline[], right = isRight(inline)) => {
    let out = "";
    for (let i = 0; i < inline.length; i++) {
      const run = inline[i]!;
      if (isPageStart(run)) {
        out += pageStart(run.page, pageAnchor(run.page));
        continue;
      }
      const link = linkOf(run);
      if (link === undefined) {
        out += text(run, right);
        continue;
      }
      // Runs of one link in different styles are one anchor.
      let label = text(run, right);
      while (linkOf(inline[i + 1]) === link)
        label += text(inline[++i] as TextRun, right);
      out += run.href
        ? `<a href="${escapeText(run.href)}" rel="noopener noreferrer">${label}</a>`
        : `<a href="${escapeText(hrefOf(run.place!))}">${label}</a>`;
    }
    return out;
  };
  const RTL = ' dir="rtl"';
  const attributes = (block: ReflowBlock, inline?: readonly Inline[]) => {
    const id = document.anchors.has(block.id) ? ` id="${block.id}"` : "";
    return id + (inline && isRight(inline) ? RTL : "");
  };

  let list: "ul" | "ol" | null = null;
  let number = 0;
  const closeList = () => {
    if (list) write(`</${list}>\n`);
    list = null;
  };
  for (const block of blocks) {
    if (block.kind === "item") {
      const n = parseInt(block.marker, 10);
      const kind = Number.isNaN(n) ? "ul" : "ol";
      if (list !== kind) {
        closeList();
        // Its bullets stand at the side its first line starts at.
        const dir = isRight(block.inline) ? RTL : "";
        write(
          kind === "ol" && n !== 1
            ? `<ol start="${n}"${dir}>\n`
            : `<${kind}${dir}>\n`,
        );
        list = kind;
        number = n - 1;
      }
      // A number out of turn is written, so the list counts as the PDF does.
      const value = kind === "ol" && n !== number + 1 ? ` value="${n}"` : "";
      number = n;
      write(
        `<li${value}${attributes(block, block.inline)}>${words(block.inline)}</li>\n`,
      );
      continue;
    }
    closeList();
    switch (block.kind) {
      case "heading":
        write(
          `<h${block.level}${attributes(block, block.inline)}>${words(block.inline)}</h${block.level}>\n`,
        );
        break;
      case "paragraph":
        write(
          `<p${attributes(block, block.inline)}>${words(block.inline)}</p>\n`,
        );
        break;
      case "page": {
        const start = pageStart(block.page, pageAnchor(block.page));
        if (start) write(`<div>${start}</div>\n`);
        break;
      }
      case "picture": {
        const { box, pageIndex } = block.picture;
        const px = (points: number) => Math.round((points * 96) / 72);
        write(
          `<figure${attributes(block)}><img src="${sourceOf(block)}" alt="Picture on page ${pageIndex + 1}" width="${px(box[2] - box[0])}" height="${px(box[3] - box[1])}" /></figure>\n`,
        );
        break;
      }
      case "table": {
        const [head = [], ...body] = block.rows;
        const right = !!block.rightToLeft;
        const row = (cells: readonly TextRun[][], header: boolean) =>
          `<tr>${cells
            .map((cell) => {
              const letters = plain(cell);
              const inside =
                right && isFromTheLeft(letters)
                  ? `<bdi dir="ltr">${words(cell, false)}</bdi>`
                  : words(cell, right || readsFromTheRight(letters, false));
              const dir =
                !right && readsFromTheRight(letters, false) ? RTL : "";
              return header && inside
                ? `<th scope="col"${dir}>${inside}</th>`
                : `<td${dir}>${inside}</td>`;
            })
            .join("")}</tr>\n`;
        write(
          `<div class="table"${right ? RTL : ""}><table${attributes(block)}${right ? RTL : ""}>\n<thead>\n${row(head, true)}</thead>\n`,
        );
        if (body.length)
          write(
            `<tbody>\n${body.map((cells) => row(cells, false)).join("")}</tbody>\n`,
          );
        write("</table></div>\n");
        break;
      }
    }
  }
  closeList();
}
