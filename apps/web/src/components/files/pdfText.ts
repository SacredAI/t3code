import type { ReviewCommentPassage } from "@t3tools/contracts/composerContext";
import type { PDFDocumentProxy } from "pdfjs-dist";

/** How much text tells one place from others, short enough to outlast an edit further along. */
export const PDF_CONTEXT_LENGTH = 32;

/** PDFs place white space by position rather than as characters, and it moves as a paragraph wraps. */
export const withoutSpace = (text: string) => text.replaceAll(/\s/g, "");

type PassageText = Pick<ReviewCommentPassage, "quote" | "prefix" | "suffix">;

function passageInContext(text: string, { quote, prefix, suffix }: PassageText) {
  for (const [before, after] of [
    [prefix, suffix],
    [prefix, ""],
    ["", suffix],
  ] as const) {
    if (before + after === "") continue;
    const start = text.indexOf(before + withoutSpace(quote) + after);
    if (start >= 0) return start + before.length;
  }
  return -1;
}

/** Where a page's text, without space, holds a passage, or -1 when it could be more than one place. */
export function pdfPassageStart(text: string, passage: PassageText) {
  const start = passageInContext(text, passage);
  if (start >= 0) return start;
  const quote = withoutSpace(passage.quote);
  const only = text.indexOf(quote);
  return only === text.lastIndexOf(quote) ? only : -1;
}

interface PageText {
  readonly text: string;
  /** Each run's first character in `text`, and its baseline as a fraction of the page's height. */
  readonly runs: readonly { readonly start: number; readonly top: number }[];
}

const pageTexts = new WeakMap<PDFDocumentProxy, Map<number, Promise<PageText>>>();

function pageText(pdf: PDFDocumentProxy, index: number): Promise<PageText> {
  const pages = pageTexts.get(pdf) ?? new Map<number, Promise<PageText>>();
  pageTexts.set(pdf, pages);
  const known = pages.get(index);
  if (known) return known;
  const reading = (async () => {
    const page = await pdf.getPage(index + 1);
    const viewport = page.getViewport({ scale: 1 });
    let text = "";
    const runs: { start: number; top: number }[] = [];
    for (const item of (await page.getTextContent()).items) {
      const run = "str" in item ? withoutSpace(item.str) : "";
      if (!("str" in item) || run === "") continue;
      const [, top] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
      runs.push({ start: text.length, top: top! / viewport.height });
      text += run;
    }
    return { text, runs };
  })();
  pages.set(index, reading);
  return reading;
}

const pagesAt = (pdf: PDFDocumentProxy, index: number, distance: number) =>
  [...new Set([index + distance, index - distance])].filter(
    (page) => page >= 0 && page < pdf.numPages,
  );

/** An edit moves text by the pages it adds or removes, and one more where a page break shifts. */
const editReach = (from: PDFDocumentProxy, to: PDFDocumentProxy) =>
  Math.abs(to.numPages - from.numPages) + 1;

/** The page number that holds a passage in `pdf`, or `page` when none does. */
export async function findPdfPassagePage(
  pdf: PDFDocumentProxy,
  passage: PassageText,
  page: number,
  shown: PDFDocumentProxy | null,
) {
  const reach = shown ? editReach(shown, pdf) : pdf.numPages;
  const quote = withoutSpace(passage.quote);
  const quoted: number[] = [];
  for (let distance = 0; distance <= reach; distance++)
    for (const index of pagesAt(pdf, page - 1, distance)) {
      const { text } = await pageText(pdf, index);
      if (passageInContext(text, passage) >= 0) return index + 1;
      if (text.includes(quote)) quoted.push(index + 1);
    }
  // A page break takes away the text on both sides of a line.
  return quoted.length === 1 ? quoted[0]! : page;
}

/** A page's index, and a fraction of its height. */
export interface PdfPlace {
  readonly page: number;
  readonly top: number;
}

/** Where the first text from `view` on has gone in an edited document, or null when it is all new. */
export async function followPdfText(
  from: PDFDocumentProxy,
  to: PDFDocumentProxy,
  view: PdfPlace,
): Promise<{ readonly from: PdfPlace; readonly to: PdfPlace } | null> {
  const nearby = await Promise.all(
    [-1, 0, 1, 2]
      .map((distance) => view.page + distance)
      .filter((page) => page >= 0 && page < from.numPages)
      .map(async (page) => ({ page, ...(await pageText(from, page)) })),
  );
  const allText = nearby.map(({ text }) => text).join("\n");
  const lines = nearby
    .filter(({ page }) => page === view.page || page === view.page + 1)
    .flatMap(({ page, text, runs }) =>
      runs
        .filter(({ top }) => page > view.page || top >= view.top)
        .map(({ start, top }) => ({
          page,
          top,
          text: text.slice(start, start + PDF_CONTEXT_LENGTH),
        })),
    )
    // Running headers repeat from page to page, so they would seem not to have moved.
    .filter(
      (line) =>
        line.text.length === PDF_CONTEXT_LENGTH &&
        allText.indexOf(line.text) === allText.lastIndexOf(line.text),
    );
  for (const line of lines)
    for (let distance = 0; distance <= editReach(from, to); distance++)
      for (const page of pagesAt(to, line.page, distance)) {
        const { text, runs } = await pageText(to, page);
        const start = text.indexOf(line.text);
        const run = start < 0 ? undefined : runs.findLast((run) => run.start <= start);
        if (run) return { from: line, to: { page, top: run.top } };
      }
  return null;
}
