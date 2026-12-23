import * as Schema from "effect/Schema";

import { AssetCreateUrlResult } from "./assets.ts";
import { PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

const PathString = TrimmedNonEmptyString.check(Schema.isMaxLength(4096));

export const TypstDocument = Schema.Struct({
  /** The project folder, which Typst resolves absolute imports against. */
  cwd: PathString,
  /** Relative to `cwd`, or absolute for a document outside it. */
  path: PathString,
});
export type TypstDocument = typeof TypstDocument.Type;

export const TypstProblem = Schema.Struct({
  path: Schema.String,
  line: PositiveInt,
  message: Schema.String,
});
export type TypstProblem = typeof TypstProblem.Type;

export const TypstPreviewState = Schema.Struct({
  /** The last pages that compiled, as a PDF; null until the document first does. */
  pages: Schema.NullOr(
    Schema.Struct({
      /** Changes only when the pages do, unlike the URL, which is signed for each reader. */
      revision: Schema.String,
      relativeUrl: AssetCreateUrlResult.fields.relativeUrl,
    }),
  ),
  /** What stops the current source from compiling; empty when the pages are up to date. */
  problems: Schema.Array(TypstProblem),
});
export type TypstPreviewState = typeof TypstPreviewState.Type;

/** In points from the top left of a page. */
export const TypstPoint = Schema.Struct({
  page: PositiveInt,
  x: Schema.Finite,
  y: Schema.Finite,
});
export type TypstPoint = typeof TypstPoint.Type;

export const TypstLocateInput = Schema.Struct({
  ...TypstDocument.fields,
  start: TypstPoint,
  end: TypstPoint,
});
export type TypstLocateInput = typeof TypstLocateInput.Type;

/** The source that produced a passage, in the document or a file it includes. */
export const TypstSource = Schema.Struct({
  path: Schema.String,
  startLine: PositiveInt,
  endLine: PositiveInt,
  contents: Schema.String,
});
export type TypstSource = typeof TypstSource.Type;

export class TypstPreviewError extends Schema.TaggedError<TypstPreviewError>()(
  "TypstPreviewError",
  {
    path: Schema.String,
    stage: Schema.Literals(["open", "unsupported", "install", "start", "export", "locate"]),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.stage) {
      case "open":
        return "The Typst document could not be opened.";
      case "unsupported":
        return "Typst previews are not available on this machine.";
      case "install":
        return "Tinymist, which renders Typst documents, could not be installed.";
      case "start":
        return "Tinymist, which renders Typst documents, could not be started.";
      case "export":
        return "The Typst document could not be rendered.";
      case "locate":
        return "The source of this passage could not be read.";
    }
  }
}
