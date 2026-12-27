import * as Schema from "effect/Schema";
import { PositiveInt, ProjectId } from "./baseSchemas.ts";
import { PullRequestCheckStatus } from "./pullRequest.ts";

export const LabelQueueInput = Schema.Struct({
  projectId: ProjectId,
  after: Schema.optional(Schema.Number),
});
export type LabelQueueInput = typeof LabelQueueInput.Type;

const LabelQueueEntry = Schema.Struct({
  number: PositiveInt,
  title: Schema.String,
  base: Schema.String,
  autoMerge: Schema.Boolean,
  labels: Schema.Array(Schema.String),
});
export type LabelQueueEntry = typeof LabelQueueEntry.Type;

const LabelQueueCheck = Schema.Struct({
  name: Schema.String,
  status: PullRequestCheckStatus,
  startedAt: Schema.NullOr(Schema.String),
});
export type LabelQueueCheck = typeof LabelQueueCheck.Type;

export const LabelQueue = Schema.Struct({
  observedAt: Schema.Number,
  entries: Schema.Array(LabelQueueEntry),
  canLabel: Schema.Boolean,
  incomplete: Schema.Boolean,
  lastChange: Schema.NullOr(Schema.String),
  front: Schema.NullOr(
    Schema.Struct({
      number: PositiveInt,
      since: Schema.NullOr(Schema.String),
      checks: Schema.NullOr(Schema.Array(LabelQueueCheck)),
    }),
  ),
});
export type LabelQueue = typeof LabelQueue.Type;
