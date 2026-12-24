import type { ReviewCommentPassage } from "@t3tools/contracts/composerContext";
import type { TypstPoint } from "@t3tools/contracts/typst";
import { clampReviewCommentShortString } from "@t3tools/shared/reviewCommentFormat";

import { PDF_CONTEXT_LENGTH, pdfPassageStart, withoutSpace } from "./pdfText";
import type { RenderedPdfPage } from "./PdfViewer";

export interface PdfPassageSelection extends Omit<ReviewCommentPassage, "documentPath"> {
  readonly start: TypstPoint;
  readonly end: TypstPoint;
  readonly boxes: readonly PageBox[];
}

/** Fractions of the page, so a box keeps its place when the page is resized. */
export interface PageBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

interface PageCharacter {
  readonly node: Text;
  readonly offset: number;
}

/** A page's text without its white space, and where the page shows each character of it. */
function pageCharacters(layer: HTMLElement) {
  const at: PageCharacter[] = [];
  let text = "";
  const walker = layer.ownerDocument.createTreeWalker(layer, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const { data } = node as Text;
    for (let offset = 0; offset < data.length; offset++) {
      if (/\s/.test(data[offset]!)) continue;
      at.push({ node: node as Text, offset });
      text += data[offset];
    }
  }
  return { at, text };
}

/** One box for each run of text, as a browser reports a covered run twice in a range's own boxes. */
function characterBoxes(layer: HTMLElement, characters: readonly PageCharacter[]): PageBox[] {
  const page = layer.getBoundingClientRect();
  const boxes: PageBox[] = [];
  let from = 0;
  for (let index = 1; index <= characters.length; index++) {
    const first = characters[from]!;
    if (characters[index]?.node === first.node) continue;
    const range = layer.ownerDocument.createRange();
    range.setStart(first.node, first.offset);
    range.setEnd(first.node, characters[index - 1]!.offset + 1);
    const box = range.getBoundingClientRect();
    boxes.push({
      left: (box.left - page.left) / page.width,
      top: (box.top - page.top) / page.height,
      width: box.width / page.width,
      height: box.height / page.height,
    });
    from = index;
  }
  return boxes;
}

/** Where a page holds a passage, or no boxes once an edit has removed it. */
export function pdfPassageBoxes(
  { textLayer: layer }: RenderedPdfPage,
  passage: Pick<ReviewCommentPassage, "quote" | "prefix" | "suffix">,
): PageBox[] {
  const { at, text } = pageCharacters(layer);
  const start = pdfPassageStart(text, passage);
  const end = start + withoutSpace(passage.quote).length;
  return start < 0 ? [] : characterBoxes(layer, at.slice(start, end));
}

/** Drops the half of a character, such as a math letter, that a slice cut through. */
const wholeCharacters = (text: string) => text.replaceAll(/^[\udc00-\udfff]|[\ud800-\udbff]$/g, "");

/** The selected text of the first page a selection touches. */
export function readPdfPassageSelection(root: HTMLElement): PdfPassageSelection | null {
  const selection = root.ownerDocument.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  for (const layer of root.querySelectorAll<HTMLElement>("[data-pdf-text-layer]")) {
    if (!range.intersectsNode(layer)) continue;
    const { at, text } = pageCharacters(layer);
    const selected = ({ node, offset }: PageCharacter) =>
      range.intersectsNode(node) &&
      range.comparePoint(node, offset) >= 0 &&
      range.comparePoint(node, offset + 1) <= 0;
    const first = at.findIndex(selected);
    if (first < 0) continue;
    const last = at.findLastIndex(selected);
    const quote = clampReviewCommentShortString(readableText(layer, at[first]!, at[last]!));
    const quoteEnd = first + withoutSpace(quote).length;
    const prefix = wholeCharacters(text.slice(Math.max(0, first - PDF_CONTEXT_LENGTH), first));
    const suffix = wholeCharacters(text.slice(quoteEnd, quoteEnd + PDF_CONTEXT_LENGTH));
    const boxes = characterBoxes(layer, at.slice(first, last + 1));
    const page = Number(layer.dataset.pdfTextLayer);
    const pixelsPerPoint = Number(layer.style.getPropertyValue("--total-scale-factor"));
    const pointAt = (character: PageCharacter): TypstPoint => {
      const [box] = characterBoxes(layer, [character]);
      return {
        page,
        x: ((box!.left + box!.width / 2) * layer.offsetWidth) / pixelsPerPoint,
        y: ((box!.top + box!.height / 2) * layer.offsetHeight) / pixelsPerPoint,
      };
    };
    return {
      page,
      quote,
      prefix,
      suffix,
      boxes,
      start: pointAt(at[first]!),
      end: pointAt(at[last]!),
    };
  }
  return null;
}

/** Text with one space for each gap and line break. */
function readableText(layer: HTMLElement, first: PageCharacter, last: PageCharacter): string {
  const range = layer.ownerDocument.createRange();
  range.setStart(first.node, first.offset);
  range.setEnd(last.node, last.offset + 1);
  const fragment = range.cloneContents();
  for (const lineBreak of fragment.querySelectorAll("br")) lineBreak.replaceWith(" ");
  return (fragment.textContent ?? "").replaceAll(/\s+/g, " ").trim();
}
