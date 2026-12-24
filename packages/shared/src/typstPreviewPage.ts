import {
  type ComposerContextRecord,
  ReviewCommentContextRecord,
  ReviewCommentPassage,
} from "@t3tools/contracts/composerContext";
import { TypstPoint, TypstPreviewState } from "@t3tools/contracts/typst";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** What a mobile client shows on the server's Typst page, posted to it as a `message` event. */
export const TypstPageState = Schema.Struct({
  ...TypstPreviewState.fields,
  documentPath: Schema.String,
  /** False without a thread to send comments to. */
  commentable: Schema.Boolean,
  comments: Schema.Array(
    Schema.Struct({ id: Schema.String, passage: ReviewCommentPassage, text: Schema.String }),
  ),
});
export type TypstPageState = typeof TypstPageState.Type;

/** What the page tells the app, as JSON. */
export const TypstPageEvent = Schema.Union([
  /** The page can take its state. */
  Schema.Struct({ type: Schema.Literal("ready") }),
  Schema.Struct({
    type: Schema.Literal("comment"),
    passage: ReviewCommentPassage,
    start: TypstPoint,
    end: TypstPoint,
  }),
  Schema.Struct({ type: Schema.Literal("delete"), commentId: Schema.String }),
]);
export type TypstPageEvent = typeof TypstPageEvent.Type;

const decodeEvent = Schema.decodeUnknownOption(Schema.fromJsonString(TypstPageEvent));

export const readTypstPageEvent = (data: string): TypstPageEvent | null =>
  Option.getOrNull(decodeEvent(data));

const isReviewComment = Schema.is(ReviewCommentContextRecord);

/** `records` are the thread draft's, or null without a thread. */
export function typstPageState(
  documentPath: string,
  preview: TypstPreviewState,
  records: ReadonlyArray<ComposerContextRecord> | null,
): TypstPageState {
  return {
    ...preview,
    documentPath,
    commentable: records !== null,
    comments: (records ?? []).flatMap((record) =>
      isReviewComment(record) && record.passage?.documentPath === documentPath && record.text
        ? [{ id: record.contextId, passage: record.passage, text: record.text }]
        : [],
    ),
  };
}

export const typstPreviewPageUrl = (httpBaseUrl: string): string =>
  new URL("/typst-preview.html", httpBaseUrl).href;
