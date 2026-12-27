import type { PullRequestRef } from "@t3tools/contracts/pullRequest";
import * as Effect from "effect/Effect";

import * as PullRequestService from "../../../pullRequest/PullRequestService.ts";
import { PullRequestForgeError } from "./tools.ts";

import { queueActions, queueTarget, supportsLabelQueue } from "@t3tools/shared/endlaQueue";

export const QUEUED_PULL_REQUEST_NEXT =
  "Asked to join the queue, not merged. The queue swaps the label for queue-N, or for merge-queue-denied-<reason> if it refuses.";

const refuse = (detail: string) => Effect.fail(new PullRequestForgeError({ detail }));

/** The queue denies a PR that is not approved yet, so the approval always lands first. */
export const approveAndQueue = Effect.fn("PullRequestsToolkit.approveAndQueue")(function* (
  pullRequests: PullRequestService.PullRequestService["Service"],
  ref: PullRequestRef,
  expectedHeadSha: string,
) {
  if (!supportsLabelQueue("github", `${ref.host}/${ref.repository}`)) {
    return yield* refuse(`Only ${queueTarget.repository} has this queue. Use pull_request_merge.`);
  }
  const { headSha, isDraft, reviewDecision, state } = yield* pullRequests.summary({
    ...ref,
    allowStale: false,
  });
  if (state !== "open") return yield* refuse(`PR #${ref.number} is already ${state}.`);
  if (isDraft) return yield* refuse(`PR #${ref.number} is a draft. Mark it ready first.`);
  if (headSha === undefined || !PullRequestService.isHeadSha(headSha, expectedHeadSha)) {
    return yield* refuse(
      `The head is now ${headSha ?? "unknown"}, not ${expectedHeadSha}. Review the new commits first.`,
    );
  }
  if (reviewDecision !== "approved") {
    yield* pullRequests.submitReview({
      ...ref,
      verdict: "approve",
      body: "",
      comments: [],
      expectedHeadSha,
    });
  }
  yield* pullRequests.setLabels({ ...ref, labels: [queueActions.queue], applied: true }).pipe(
    Effect.mapError(
      (cause) =>
        new PullRequestForgeError({
          detail: `The PR is approved but not queued: ${cause.message} Call again to queue it.`,
          cause,
        }),
    ),
  );
});
