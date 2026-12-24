import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { TypstSource } from "@t3tools/contracts/typst";
import {
  buildReviewCommentContextRecord,
  passageReviewCommentTarget,
} from "@t3tools/shared/reviewCommentFormat";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { useContext, useState } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import { DiffCommentAnnotation } from "~/components/diffs/DiffCommentAnnotation";
import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { useDelayedStatus } from "~/hooks/useDelayedStatus";
import { reviewCommentContextId, reviewCommentFromRecord } from "~/lib/composerContextRecords";
import type { ReviewCommentContext } from "~/reviewCommentContext";
import { clientHostEnvironmentAtom } from "~/state/clientHostEnvironment";
import { useEnvironmentHttpBaseUrl } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { typstEnvironment } from "~/state/typst";
import { useAtomCommand } from "~/state/use-atom-command";

import { nextFileCommentId } from "./fileCommentAnnotations";
import { FileSurfaceFailure, FileSurfaceLoading } from "./fileSurfaceChrome";
import type { PdfPassageSelection } from "./pdfPassage";
import { PreviewPositionKey } from "./previewPosition";
import { TypstDocument } from "./TypstDocument";

const EMPTY_REVIEW_COMMENTS: readonly ReviewCommentContext[] = [];

const fileLines = (contents: string) =>
  contents.split(/\r\n|\r|\n/).map((content, index) => ({
    change: "context" as const,
    oldLineNumber: index + 1,
    newLineNumber: index + 1,
    oldPosition: index + 1,
    newPosition: index + 1,
    content,
  }));

interface PassageDraft {
  readonly id: string;
  readonly selection: PdfPassageSelection;
  readonly source: Promise<TypstSource | null>;
  readonly text: string;
}

export function TypstFilePreview(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly cwd: string;
  readonly path: string;
}) {
  const { environmentId, composerDraftTarget, cwd, path } = props;
  const gt = useGT();
  const preview = useEnvironmentQuery(
    typstEnvironment.preview({ environmentId, input: { cwd, path } }),
  );
  const locate = useAtomCommand(typstEnvironment.locate);
  const httpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const isLocalFile = useAtomValue(clientHostEnvironmentAtom(environmentId));
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const openLink = useOpenLink(props.threadRef);
  const positionKey = useContext(PreviewPositionKey);
  const addReviewComment = useComposerDraftStore((store) => store.addReviewComment);
  const removeReviewComment = useComposerDraftStore((store) => store.removeReviewComment);
  const reviewComments = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.reviewComments ?? EMPTY_REVIEW_COMMENTS,
  );
  const [draft, setDraft] = useState<PassageDraft | null>(null);
  const installing = useDelayedStatus(path, preview.data === null ? true : null, 2_000);

  // Asked for as the comment starts, since the pages can change while it is written.
  const sourceOf = async ({ start, end }: PdfPassageSelection) => {
    const located = await locate({ environmentId, input: { cwd, path, start, end } });
    return located._tag === "Success" ? located.value : null;
  };
  const add = async ({ id, selection, source, text }: PassageDraft) => {
    const { page, quote, prefix, suffix } = selection;
    const target = passageReviewCommentTarget(
      { documentPath: path, page, quote, prefix, suffix },
      await source,
      fileLines,
    );
    addReviewComment(
      composerDraftTarget,
      reviewCommentFromRecord(
        buildReviewCommentContextRecord(target, text, reviewCommentContextId(id)),
      ),
    );
    setDraft((current) => (current?.id === id ? null : current));
  };

  if (preview.error !== null) {
    return <FileSurfaceFailure message={preview.error} onRetry={preview.refresh} />;
  }
  const pages = preview.data?.pages ?? null;
  const src = pages && httpBaseUrl && resolveAssetUrl(httpBaseUrl, pages.relativeUrl);
  if (preview.data === null || (pages !== null && !src)) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3">
        <FileSurfaceLoading className="flex-none" />
        {installing ? (
          <p className="px-6 text-center text-xs text-muted-foreground">
            <T>The first Typst preview downloads its renderer, about 33 MB.</T>
          </p>
        ) : null}
      </div>
    );
  }
  return (
    <TypstDocument
      problems={preview.data.problems}
      pages={
        pages && src
          ? {
              viewer: {
                src,
                revision: pages.revision,
                title: path,
                isLocalFile,
                keybindings,
                ...(positionKey === null ? {} : { positionKey }),
                onOpenLink: (url, event) => {
                  void openLink(url, { event }).catch((cause: unknown) => console.error(cause));
                },
              },
              comments: reviewComments.flatMap(({ id, passage, text }) =>
                passage?.documentPath === path && text ? [{ id, passage, text }] : [],
              ),
              draft: draft && {
                selection: draft.selection,
                card: (
                  <DiffCommentAnnotation
                    key={draft.id}
                    environmentId={environmentId}
                    projectId={props.projectId}
                    ownerKey={draft.id}
                    kind="draft"
                    rangeLabel={`page ${draft.selection.page}`}
                    inputLabel={gt`Comment on selected text`}
                    text={draft.text}
                    onTextChange={(text) => setDraft({ ...draft, text })}
                    onCancel={() => setDraft(null)}
                    onComment={(text) => void add({ ...draft, text })}
                  />
                ),
              },
              onPressPages: () => {
                if (draft?.text.trim() === "") setDraft(null);
              },
              onComment: (selection) =>
                setDraft({
                  id: nextFileCommentId(),
                  selection,
                  source: sourceOf(selection),
                  text: draft?.text ?? "",
                }),
              onQuote: (selection) =>
                void add({
                  id: nextFileCommentId(),
                  selection,
                  source: sourceOf(selection),
                  text: "",
                }),
              onDelete: (id) => removeReviewComment(composerDraftTarget, id),
            }
          : null
      }
    />
  );
}
