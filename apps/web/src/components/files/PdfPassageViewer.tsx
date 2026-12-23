import type { ReviewCommentPassage } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { MessageCircleIcon, Trash2Icon } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import {
  lazy,
  Suspense,
  useState,
  type ComponentProps,
  type MouseEvent,
  type ReactNode,
} from "react";

import { Button } from "~/components/ui/button";

import { FileSelectionToolbar, resolveVisibleSelectionPlacement } from "./FileSelectionToolbar";
import { FileSurfaceLoading } from "./fileSurfaceChrome";
import {
  pdfPassageBoxes,
  readPdfPassageSelection,
  type PageBox,
  type PdfPassageSelection,
} from "./pdfPassage";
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

/** A passage's highlight, followed through each rendering of its page, with a card below it. */
function PagePassage(props: {
  readonly page: RenderedPdfPage;
  readonly passage: Passage;
  readonly commentId?: string;
  /** Where the passage was, for when an edit has removed its text. */
  readonly lastBoxes?: readonly PageBox[];
  readonly marker?: ReactNode;
  readonly card: ReactNode;
}) {
  const found = pdfPassageBoxes(props.page, props.passage);
  const boxes = found.length > 0 ? found : (props.lastBoxes ?? []);
  const [first] = boxes;
  if (first === undefined) return null;
  const left = Math.min(...boxes.map((box) => box.left));
  const bottom = Math.max(...boxes.map((box) => box.top + box.height));
  return (
    <>
      <div data-pdf-passages data-comment-id={props.commentId}>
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
      {props.marker ? (
        <div
          className="absolute right-1 -translate-y-1/2"
          style={{ top: percent(first.top + first.height / 2) }}
        >
          {props.marker}
        </div>
      ) : null}
      {props.card ? (
        <div
          className="absolute z-10 mt-1.5 w-80 max-w-full rounded-lg border border-border bg-popover text-popover-foreground shadow-lg"
          style={{ top: percent(bottom), left: `clamp(0px, ${percent(left)}, 100% - 20rem)` }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          {props.card}
        </div>
      ) : null}
    </>
  );
}

/** A PDF whose text can be commented on, with each comment highlighted where it was made. */
export function PdfPassageViewer(props: {
  readonly viewer: Omit<ComponentProps<typeof PdfViewer>, "renderOverlay" | "prepareDocument">;
  readonly comments: readonly PassageComment[];
  readonly draft?: { readonly selection: PdfPassageSelection; readonly card: ReactNode } | null;
  /** A press on the pages, outside the draft. */
  readonly onPressPages?: () => void;
  readonly onComment?: ((selection: PdfPassageSelection) => void) | undefined;
  readonly onQuote?: (selection: PdfPassageSelection) => void;
  readonly onDelete: (commentId: string) => void;
}) {
  const gt = useGT();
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
          renderOverlay={(page) => (
            <>
              {props.comments
                .filter(({ passage }) => pageOf(page.document, passage) === page.number)
                .map(({ id, passage, text }) => (
                  <PagePassage
                    key={id}
                    page={page}
                    passage={passage}
                    commentId={id}
                    marker={
                      <button
                        type="button"
                        aria-label={gt`Show comment`}
                        aria-expanded={openId === id}
                        data-pdf-passage-marker
                        className="relative flex rounded-md p-1 shadow-sm after:absolute after:-inset-2"
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={() => setOpenId(openId === id ? null : id)}
                      >
                        <MessageCircleIcon className="size-3.5" aria-hidden="true" />
                      </button>
                    }
                    card={
                      openId === id ? (
                        <div className="flex items-start gap-2 p-2.5">
                          <p
                            className="min-w-0 flex-1 whitespace-pre-wrap text-sm wrap-break-word"
                            dir="auto"
                          >
                            {text}
                          </p>
                          <Button
                            variant="ghost-muted"
                            size="icon-xs"
                            aria-label={gt`Delete comment`}
                            onClick={() => props.onDelete(id)}
                          >
                            <Trash2Icon />
                          </Button>
                        </div>
                      ) : null
                    }
                  />
                ))}
              {props.draft && pageOf(page.document, props.draft.selection) === page.number ? (
                <PagePassage
                  page={page}
                  passage={props.draft.selection}
                  lastBoxes={props.draft.selection.boxes}
                  card={props.draft.card}
                />
              ) : null}
            </>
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
