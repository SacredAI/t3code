import type { PullRequestRef } from "@t3tools/contracts/pullRequest";
import {
  approvalOf,
  approveMergeSteps,
  type ChecklistRisk,
  checklistSteps,
  hasRiskField,
  type MergeChoice,
  offersApproval,
  offersChecklist,
  type PullRequestLayer,
  type PullRequestStep,
  stackLayersLandingWith,
} from "@t3tools/shared/pullRequestChecklist";
import * as Effect from "effect/Effect";
import * as Digest from "effect/crypto/Digest";
import * as Hex from "effect/encoding/Hex";

import * as PullRequestService from "../../../pullRequest/PullRequestService.ts";
import * as McpClientInput from "../../McpClientInput.ts";
import { PullRequestForgeError } from "./tools.ts";

type PullRequests = PullRequestService.PullRequestService["Service"];

const CANNOT_LAND = "Every layer being merged must be open, ready for review and not a release.";

const NOT_DONE: Record<Exclude<McpClientInput.Approval, "accepted">, string> = {
  declined: "The user declined, so nothing was changed. Don't call this again unless they ask.",
  unconfirmed:
    "T3 Code has no approval from the user for this, so nothing was changed. Call this again to ask them.",
  // Never read: the question is this call's answer.
  asked: "Waiting for approval.",
  unavailable:
    "T3 Code cannot show this agent's user an approval card, so nothing was changed. They can use the button on the PR's page in T3 Code.",
};

const refuse = (detail: string) => Effect.fail(new PullRequestForgeError({ detail }));

/** What the user is asked to approve. */
interface Plan {
  readonly question: string;
  readonly layers: ReadonlyArray<PullRequestLayer>;
  readonly steps: ReadonlyArray<PullRequestStep>;
  readonly notes: ReadonlyArray<string>;
  /** What the agent is told once the steps are done. */
  readonly next: string;
}

const nameOf = (number: number, title: string | undefined) =>
  title === undefined ? `#${number}` : `#${number} “${title}”`;

/** Read past the cache: the user approves what the host has now. */
const readLayer = Effect.fn("PullRequestsToolkit.readLayer")(function* (
  pullRequests: PullRequests,
  reference: PullRequestRef,
) {
  yield* pullRequests.invalidate({ reference });
  const [detail, activity] = yield* Effect.all(
    [pullRequests.detail({ ...reference, allowStale: false }), pullRequests.activity(reference)],
    { concurrency: 2 },
  );
  if (detail.state !== "open") {
    return yield* refuse(`PR #${reference.number} is already ${detail.state}.`);
  }
  const { headSha } = detail;
  if (headSha === undefined) {
    return yield* refuse(`The host did not report PR #${reference.number}'s head. Try again.`);
  }
  return { reference, detail, activity, headSha };
});

const readStack = Effect.fn("PullRequestsToolkit.readStack")(function* (
  pullRequests: PullRequests,
  { reference, detail, headSha }: PullRequestLayer,
) {
  const { stacks, stackActions } = detail.capabilities;
  if (stacks !== true || stackActions !== true) return null;
  const stack = yield* pullRequests.stack(reference, { bypassCache: true });
  const layer = stack?.layers.find(({ number }) => number === reference.number);
  if (layer !== undefined && layer.headSha !== headSha) {
    return yield* refuse(`PR #${reference.number} is being pushed to. Try again.`);
  }
  return stack;
});

const describeStep = (step: PullRequestStep, checklist: string): string => {
  switch (step.kind) {
    case "describe":
      return `Complete the ${checklist} checklist in the description`;
    case "label":
      return `Add the ${step.input.labels.join(", ")} label${step.input.labels.length === 1 ? "" : "s"}`;
    case "ready":
      return "Mark ready for review";
    case "approve":
      return `Approve, with the comment “${step.input.body}”`;
    case "auto-merge":
      return "Enable rebase auto-merge, which merges once the host allows it";
  }
};

const runStep = (
  pullRequests: PullRequests,
  step: PullRequestStep,
  layers: ReadonlyArray<PullRequestLayer>,
): Effect.Effect<unknown, PullRequestService.PullRequestError> => {
  switch (step.kind) {
    case "describe":
      return pullRequests.update(step.input);
    case "label":
      return pullRequests.setLabels(step.input);
    case "ready":
      return pullRequests.runAction(step.input);
    case "approve":
      return pullRequests.submitReview(step.input);
    case "auto-merge":
      // The button pins only a stack. Here the user approved these commits and no others.
      return pullRequests.runAction({
        ...step.input,
        expectedHeadSha: layers.find(({ reference }) => reference.number === step.input.number)
          ?.headSha,
      });
  }
};

/** Everything the approval covers, so a push or an edit since then is another question. */
const coveredBy = ({ question, steps, notes, layers }: Plan) =>
  JSON.stringify([
    question,
    steps,
    notes,
    layers.map(({ headSha, detail }) => [headSha, detail.body]),
  ]);

const digestOf = Effect.fnUntraced(function* (plan: Plan) {
  const digest = yield* (yield* Digest.Digest)
    .digest(Digest.sha256, new TextEncoder().encode(coveredBy(plan)))
    .pipe(Effect.orDie);
  return Hex.encode(digest);
});

/** Always asks: no mode, setting or argument skips the card. */
const askThenRun = Effect.fn("PullRequestsToolkit.askThenRun")(function* <E, R>(
  pullRequests: PullRequests,
  key: string,
  checklist: string,
  read: Effect.Effect<Plan, E, R>,
) {
  const plan = yield* read;
  const named = (step: PullRequestStep) =>
    `${describeStep(step, checklist)}${plan.layers.length > 1 && step.kind !== "auto-merge" ? ` (#${step.input.number})` : ""}`;
  if (plan.steps.length === 0) return { done: [], next: `Nothing was left to do. ${plan.next}` };
  const digest = yield* digestOf(plan);
  const answer = yield* McpClientInput.askApproval({
    key,
    state: `${key} ${digest}`,
    message: [
      plan.question,
      plan.steps.map((step, index) => `${index + 1}. ${named(step)}`).join("\n"),
      ...plan.notes,
      // Two cards for different contents must not read the same: an answer is matched by its text.
      `${plan.layers.map(({ reference, headSha }) => `#${reference.number} at ${headSha?.slice(0, 7)}`).join(", ")} (contents ${digest.slice(0, 8)})`,
    ].join("\n\n"),
    personOnly: true,
  });
  if (answer !== "accepted") return yield* refuse(NOT_DONE[answer]);
  if ((yield* digestOf(yield* read)) !== digest) {
    return yield* refuse(
      "The PR changed while the user was being asked, so nothing was changed. Call this again to ask about it as it is now.",
    );
  }
  const done: string[] = [];
  for (const step of plan.steps) {
    yield* runStep(pullRequests, step, plan.layers).pipe(
      Effect.mapError(
        (cause) =>
          new PullRequestForgeError({
            detail: `Stopped at: ${named(step)}. ${cause.message} ${done.length === 0 ? "Nothing was done before it." : `Already done: ${done.join("; ")}.`} Calling this again asks the user again and does the rest.`,
            cause,
          }),
      ),
    );
    done.push(named(step));
  }
  return { done, next: plan.next };
});

const signedInAs = ({ detail }: PullRequestLayer) =>
  detail.viewer === undefined ? "you" : `you (${detail.viewer})`;

export const checklistAsUser = Effect.fn("PullRequestsToolkit.checklistAsUser")(function* (
  pullRequests: PullRequests,
  ref: PullRequestRef,
  risk: ChecklistRisk | null,
) {
  const read = Effect.gen(function* () {
    const layer = yield* readLayer(pullRequests, ref);
    if (!offersChecklist(layer.detail)) {
      return yield* refuse(`Only the author of PR #${ref.number} can run its checklist.`);
    }
    const riskField = hasRiskField(layer.detail.body);
    if (risk !== null && !riskField) {
      return yield* refuse(`PR #${ref.number} has no final assessed risk to set. Omit risk.`);
    }
    const stack = yield* readStack(pullRequests, layer);
    const { steps, cannotLand } = checklistSteps(layer, stack, risk);
    const arms = steps.some(({ kind }) => kind === "auto-merge");
    const landing = (
      arms && stack !== null
        ? (stackLayersLandingWith(stack, ref.number, { markedReady: true }) ?? [])
        : []
    ).map(({ number }) =>
      nameOf(number, stack?.layers.find((entry) => entry.number === number)?.title),
    );
    const staysOff = `Auto-merge stays off. ${CANNOT_LAND}`;
    return {
      question: `Run the PR checklist on ${ref.repository} ${nameOf(ref.number, layer.detail.title)} as ${signedInAs(layer)}?`,
      layers: [layer],
      steps,
      notes: [
        ...(riskField ? [`Final assessed risk: ${risk ?? "kept as is"}`] : []),
        ...(landing.length > 1 ? [`Auto-merge lands the stack: ${landing.join(", ")}`] : []),
        ...(cannotLand ? [staysOff] : []),
      ],
      next: `${cannotLand ? `${staysOff} ` : ""}Give the user this line to paste to a reviewer: rfr - ${layer.detail.url}`,
    } satisfies Plan;
  });
  return yield* askThenRun(pullRequests, "pull-request-checklist", "requester", read);
});

const METHOD: Record<MergeChoice, string> = {
  merge: "merge",
  queue: "merge queue",
  urgent: "merge queue, urgent",
  "super-urgent": "merge queue, super-urgent",
};

export const approveMergeAsUser = Effect.fn("PullRequestsToolkit.approveMergeAsUser")(function* (
  pullRequests: PullRequests,
  ref: PullRequestRef,
  choice: MergeChoice,
) {
  const read = Effect.gen(function* () {
    const chosen = yield* readLayer(pullRequests, ref);
    if (!offersApproval(chosen.detail)) {
      return yield* refuse(`The user cannot approve PR #${ref.number}.`);
    }
    const stack = yield* readStack(pullRequests, chosen);
    const landing = stack === null ? [] : stackLayersLandingWith(stack, ref.number);
    if (landing === null) return yield* refuse(CANNOT_LAND);
    const below = yield* Effect.forEach(
      landing.slice(0, -1),
      ({ number, headSha }) =>
        readLayer(pullRequests, { ...ref, number }).pipe(
          Effect.filterOrFail(
            (layer) => layer.headSha === headSha,
            () =>
              new PullRequestForgeError({ detail: `PR #${number} is being pushed to. Try again.` }),
          ),
          Effect.filterOrFail(
            (layer) => approvalOf(layer) !== "blocked",
            () =>
              new PullRequestForgeError({
                detail: `The user cannot approve PR #${number}, and nobody else has. Nothing was changed.`,
              }),
          ),
        ),
      { concurrency: 4 },
    );
    const layers = [...below, chosen];
    return {
      question: `Approve and merge ${ref.repository} ${layers.map(({ reference, detail }) => nameOf(reference.number, detail.title)).join(", ")} as ${signedInAs(chosen)}?`,
      layers,
      steps: approveMergeSteps(below, chosen, stack, choice),
      notes: [
        `Method: ${METHOD[choice]}`,
        ...(chosen.detail.autoMergeEnabled === true
          ? [
              `Auto-merge is already on${chosen.detail.autoMergeMethod === undefined ? "" : ` (${chosen.detail.autoMergeMethod})`}.`,
            ]
          : []),
      ],
      next: "It may not be merged yet. pull_request_read shows its state.",
    } satisfies Plan;
  });
  return yield* askThenRun(pullRequests, "pull-request-approve-merge", "reviewer", read);
});
