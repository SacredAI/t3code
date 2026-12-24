import type { ReviewCommentPassage } from "@t3tools/contracts/composerContext";
import { useGT } from "gt-react";
import { MessageCircleIcon, Trash2Icon } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import {
  Fragment,
  lazy,
  Suspense,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from "react";

import { Button } from "~/components/ui/button";
import { observeResize } from "~/lib/observeResize";

import { FileSelectionToolbar, resolveVisibleSelectionPlacement } from "./FileSelectionToolbar";
import { FileSurfaceLoading } from "./fileSurfaceChrome";
import { pdfMarginCardTops } from "./pdfLayout";
import { pdfPassageBoxes, readPdfPassageSelection, type PdfPassageSelection } from "./pdfPassage";
import { findPdfPassagePage } from "./pdfText";
import type { RenderedPdfPage } from "./PdfViewer";

const PdfViewer = lazy(() => import("./PdfViewer"));

export interface PassageComment {
  readonly id: string;
  readonly passage: Omit<ReviewCommentPassage, "documentPath">;
  readonly text: string;
}

type Passage = PassageComment["passage"];

/** A comment and the draft it came from share a passage, as do copies of either. */
const passageKey = ({ page, prefix, quote, suffix }: Passage) =>
  JSON.stringify([page, prefix, quote, suffix]);

const percent = (fraction: number) => `${fraction * 100}%`;

/** Room beside the pages for the cards, once there are comments to show there. */
const MARGIN = 280;

interface PassageDraft {
  readonly selection: PdfPassageSelection;
  readonly card: ReactNode;
}

/** Cards beside a page, in the order of `tops`, each a fraction of the page's height. */
function PageMargin(props: { readonly tops: readonly number[]; readonly children: ReactNode }) {
  const column = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Places the cards by heights only their layout knows, again as they or the page change size.
  useLayoutEffect(() => {
    const node = column.current!;
    const cards = Array.from(node.children) as HTMLElement[];
    const place = () => {
      const pageHeight = node.clientHeight;
      const tops = pdfMarginCardTops(
        cards.map((card, index) => ({
          wanted: props.tops[index]! * pageHeight,
          height: card.offsetHeight,
        })),
        pageHeight,
      );
      cards.forEach((card, index) => (card.style.top = `${tops[index]}px`));
    };
    place();
    const stops = [node, ...cards].map((element) => observeResize(element, place));
    return () => stops.forEach((stop) => stop());
  });
  return (
    <div
      ref={column}
      className="absolute inset-y-0 left-full ms-2 w-66 *:absolute *:inset-x-0 *:rounded-lg *:border *:border-border *:bg-popover *:text-popover-foreground *:shadow-sm"
      onPointerDown={(event) => event.stopPropagation()}
    >
      {props.children}
    </div>
  );
}

/** A page's passages, highlighted, with their cards beside the page or opened from a marker on it. */
function PagePassages(props: {
  readonly page: RenderedPdfPage;
  readonly margin: number;
  readonly comments: readonly PassageComment[];
  readonly draft: PassageDraft | null;
  readonly openId: string | null;
  readonly onOpen: (commentId: string | null) => void;
  readonly onDelete: (commentId: string) => void;
}) {
  const gt = useGT();
  const { page, margin, draft, openId } = props;
  const passages = props.comments.map((comment) => ({
    id: comment.id as string | null,
    text: comment.text,
    boxes: pdfPassageBoxes(page, comment.passage),
  }));
  if (draft) {
    const found = pdfPassageBoxes(page, draft.selection);
    // Where the passage was, for when an edit has removed its text.
    passages.push({
      id: null,
      text: "",
      boxes: found.length > 0 ? found : [...draft.selection.boxes],
    });
  }
  const shown = passages
    .filter(({ boxes }) => boxes.length > 0)
    .map((passage) => ({ ...passage, top: passage.boxes[0]!.top }))
    .sort((one, other) => one.top - other.top);
  const deleteButton = (id: string) => (
    <Button
      variant="ghost-muted"
      size="icon-xs"
      aria-label={gt`Delete comment`}
      onClick={() => props.onDelete(id)}
    >
      <Trash2Icon />
    </Button>
  );
  return (
    <>
      {shown.map(({ id, boxes }) => (
        <div
          key={id ?? "draft"}
          data-pdf-passages
          data-comment-id={id ?? undefined}
          data-open={id !== null && openId === id ? "" : undefined}
        >
          {boxes.map((box) => (
            <span
              key={`${box.left}:${box.top}`}
              style={{
                left: percent(box.left),
                top: percent(box.top),
                width: percent(box.width),
                height: percent(box.height),
              }}
            />
          ))}
        </div>
      ))}
      {margin > 0 && shown.length > 0 ? (
        <PageMargin tops={shown.map(({ top }) => top)}>
          {/* Focusing a new draft scrolls to where it is, which is before the cards are placed. */}
          {shown.map(({ id, text, top }) =>
            id === null ? (
              <div key="draft" style={{ top: percent(top) }}>
                {draft?.card}
              </div>
            ) : (
              <div
                key={id}
                data-open={openId === id ? "" : undefined}
                className="group flex items-start gap-1 p-2.5 data-open:ring-2 data-open:ring-ring/50"
                style={{ top: percent(top) }}
              >
                <button
                  type="button"
                  aria-expanded={openId === id}
                  className="line-clamp-6 min-w-0 flex-1 text-start text-sm whitespace-pre-wrap wrap-break-word aria-expanded:line-clamp-none"
                  dir="auto"
                  onClick={() => props.onOpen(openId === id ? null : id)}
                >
                  {text}
                </button>
                <span className="-my-1 -me-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
                  {deleteButton(id)}
                </span>
              </div>
            ),
          )}
        </PageMargin>
      ) : null}
      {margin > 0
        ? null
        : shown.map(({ id, text, boxes, top }) => (
            <Fragment key={id ?? "draft"}>
              {id === null ? null : (
                <button
                  type="button"
                  aria-label={gt`Show comment`}
                  aria-expanded={openId === id}
                  data-pdf-passage-marker
                  className="absolute right-1 flex -translate-y-1/2 rounded-md p-1 shadow-sm after:absolute after:-inset-2"
                  style={{ top: percent(top + boxes[0]!.height / 2) }}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={() => props.onOpen(openId === id ? null : id)}
                >
                  <MessageCircleIcon className="size-3.5" aria-hidden="true" />
                </button>
              )}
              {id === null || openId === id ? (
                <div
                  className="absolute z-10 mt-1.5 w-80 max-w-full rounded-lg border border-border bg-popover text-popover-foreground shadow-lg"
                  style={{
                    top: percent(Math.max(...boxes.map((box) => box.top + box.height))),
                    left: `clamp(0px, ${percent(Math.min(...boxes.map((box) => box.left)))}, 100% - 20rem)`,
                  }}
                  onPointerDown={(event) => event.stopPropagation()}
                >
                  {id === null ? (
                    draft?.card
                  ) : (
                    <div className="flex items-start gap-2 p-2.5">
                      <p
                        className="min-w-0 flex-1 whitespace-pre-wrap text-sm wrap-break-word"
                        dir="auto"
                      >
                        {text}
                      </p>
                      {deleteButton(id)}
                    </div>
                  )}
                </div>
              ) : null}
            </Fragment>
          ))}
    </>
  );
}

/** A PDF whose text can be commented on, with each comment highlighted where it was made. */
export function PdfPassageViewer(props: {
  readonly viewer: Omit<
    ComponentProps<typeof PdfViewer>,
    "renderOverlay" | "prepareDocument" | "margin"
  >;
  readonly comments: readonly PassageComment[];
  readonly draft?: PassageDraft | null;
  /** A press on the pages, outside the draft. */
  readonly onPressPages?: () => void;
  readonly onComment?: ((selection: PdfPassageSelection) => void) | undefined;
  readonly onQuote?: (selection: PdfPassageSelection) => void;
  readonly onDelete: (commentId: string) => void;
}) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  // Edits move passages to other pages. The replaced document's pages stay until each is redrawn.
  const [pages, setPages] = useState<ReadonlyMap<PDFDocumentProxy, ReadonlyMap<string, number>>>(
    new Map(),
  );
  const pageOf = (document: PDFDocumentProxy, passage: Passage) =>
    pages.get(document)?.get(passageKey(passage)) ?? passage.page;
  const prepareDocument = async (document: PDFDocumentProxy, shown: PDFDocumentProxy | null) => {
    const passages = props.comments.map(({ passage }) => passage);
    if (props.draft) passages.push(props.draft.selection);
    const found = await Promise.all(
      passages.map(async (passage) => {
        const page = shown ? pageOf(shown, passage) : passage.page;
        return [
          passageKey(passage),
          await findPdfPassagePage(document, passage, page, shown),
        ] as const;
      }),
    );
    setPages((old) => {
      const next = new Map([[document, new Map(found)]]);
      if (shown) next.set(shown, new Map(old.get(shown)));
      return next;
    });
  };
  const act = (action: (selection: PdfPassageSelection) => void) =>
    function takeSelection(selection: PdfPassageSelection) {
      root?.ownerDocument.getSelection()?.removeAllRanges();
      setOpenId(null);
      action(selection);
    };
  const openAt = (event: MouseEvent) => {
    if (!root || !(event.target as Element).closest("[data-pdf-text-layer]")) return;
    if (root.ownerDocument.getSelection()?.isCollapsed === false) return;
    for (const box of root.querySelectorAll("[data-comment-id] > *")) {
      const { left, right, top, bottom } = box.getBoundingClientRect();
      if (
        event.clientX >= left &&
        event.clientX <= right &&
        event.clientY >= top &&
        event.clientY <= bottom
      )
        return setOpenId((box.parentElement as HTMLElement).dataset.commentId ?? null);
    }
  };
  return (
    <div
      ref={setRoot}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
      onPointerDown={() => {
        setOpenId(null);
        props.onPressPages?.();
      }}
      onClick={openAt}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented || openId === null) return;
        event.preventDefault();
        event.stopPropagation();
        setOpenId(null);
      }}
    >
      <Suspense fallback={<FileSurfaceLoading />}>
        <PdfViewer
          {...props.viewer}
          prepareDocument={prepareDocument}
          margin={props.comments.length > 0 ? MARGIN : 0}
          renderOverlay={(page, margin) => (
            <PagePassages
              page={page}
              margin={margin}
              comments={props.comments.filter(
                ({ passage }) => pageOf(page.document, passage) === page.number,
              )}
              draft={
                props.draft && pageOf(page.document, props.draft.selection) === page.number
                  ? props.draft
                  : null
              }
              openId={openId}
              onOpen={setOpenId}
              onDelete={props.onDelete}
            />
          )}
        />
      </Suspense>
      <FileSelectionToolbar
        container={root}
        resolveSelection={() => {
          const range = root && readPdfPassageSelection(root);
          const region = root?.querySelector('[role="region"]');
          const selection = root?.ownerDocument.getSelection();
          if (!range || !region || !selection) return null;
          const bounds = region.getBoundingClientRect();
          const placement = resolveVisibleSelectionPlacement(bounds, [
            ...selection.getRangeAt(0).getClientRects(),
          ]);
          if (!placement) return null;
          // A phone shows its own menu beside the text, so the actions go to the foot of the pages.
          const foot = bounds.bottom - 8;
          return root.ownerDocument.defaultView?.matchMedia("(pointer: coarse)").matches
            ? { range, placement: { ...placement, selection: { top: foot, bottom: foot } } }
            : { range, placement };
        }}
        disabled={!props.onComment && !props.onQuote}
        {...(props.onComment ? { onComment: act(props.onComment) } : {})}
        {...(props.onQuote ? { onQuote: act(props.onQuote) } : {})}
      />
    </div>
  );
}
