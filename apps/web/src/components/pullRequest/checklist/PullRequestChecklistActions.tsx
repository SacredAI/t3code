import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  PullRequestActivity,
  PullRequestDetail,
  PullRequestDetailView,
  PullRequestRef,
  PullRequestStack,
  PullRequestStackHead,
} from "@t3tools/contracts/pullRequest";
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import { ChevronDownIcon, ListChecksIcon } from "lucide-react";
import { useState } from "react";

import { namedClipboardTarget, writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { Button } from "../../ui/button";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../../ui/menu";
import { toastManager } from "../../ui/toast";
import {
  latestPullRequestReviewOutcomes,
  mergeHeadPin,
  readableFailure,
} from "../pullRequestDetail.logic";
import { PullRequestGlyph } from "../pullRequestIcons";
import {
  MERGE_CHOICES,
  CHECKLIST_RISKS,
  type MergeChoice,
  type ChecklistRisk,
  allowsAutoMerge,
  completeRequesterChecklist,
  completeReviewerChecklist,
  hasRiskField,
  stackLayersLandingWith,
} from "./pullRequestChecklist.logic";

interface Step {
  readonly label: string;
  readonly run: () => Promise<AtomCommandResult<unknown, unknown>>;
}

type Flow = "checklist" | "approve";

interface Layer {
  readonly reference: PullRequestRef;
  readonly detail: PullRequestDetail;
  readonly activity: Pick<PullRequestActivity, "comments" | "commits" | "currentApprovers">;
  readonly headSha: string | undefined;
}

function approvalOf({ detail, activity }: Layer): "done" | "needed" | "blocked" {
  const approvers = latestPullRequestReviewOutcomes(activity).filter(
    (entry) => entry.outcome === "approved" && !entry.stale,
  );
  if (
    detail.viewer !== undefined &&
    approvers.some((entry) => entry.actor?.login === detail.viewer)
  ) {
    return "done";
  }
  // GitHub refuses approvals from the author.
  if (detail.viewerPermissions.verdicts.includes("approve")) return "needed";
  return approvers.length > 0 || detail.reviewDecision === "approved" ? "done" : "blocked";
}

/** The `pr-checklist` and `merge-pr` workflows as header buttons. */
export function PullRequestChecklistActions({
  environmentId,
  reference,
  detail,
  shownHeadSha,
  stack,
  stackPending,
  onActed,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  detail: PullRequestDetailView;
  /** The head the reader was shown; the stack read can run ahead of it. */
  shownHeadSha: string | undefined;
  stack: PullRequestStack | null;
  /** The host has not yet said whether this pull request is in a stack. */
  stackPending: boolean;
  onActed: () => void;
}) {
  const canWrite = useAtomValue(pullRequestEnvironment.runAction.permissionAtom(environmentId));
  const update = useAtomCommand(pullRequestEnvironment.update, { reportFailure: false });
  const setLabels = useAtomCommand(pullRequestEnvironment.setLabels, { reportFailure: false });
  const runAction = useAtomCommand(pullRequestEnvironment.runAction, { reportFailure: false });
  const submitReview = useAtomCommand(pullRequestEnvironment.submitReview, {
    reportFailure: false,
  });
  const readDetail = useAtomQueryRunner(pullRequestEnvironment.detail, {
    reportFailure: false,
    refresh: true,
  });
  const readActivity = useAtomQueryRunner(pullRequestEnvironment.activity, {
    reportFailure: false,
    refresh: true,
  });
  const [running, setRunning] = useState<Flow | null>(null);
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const flowName = { checklist: gt`PR checklist`, approve: gt`Approve & merge` };

  if (detail.state !== "open") return null;
  const isAuthor = detail.viewer === undefined || detail.author?.login === detail.viewer;
  // GitHub refuses approvals from the author.
  const canApprove = detail.viewerPermissions.verdicts.includes("approve");
  const disabled = !canWrite || running !== null || stackPending;
  const shown: Layer = { reference, detail, activity: detail, headSha: shownHeadSha };
  const landing = stack === null ? null : stackLayersLandingWith(stack, reference.number);
  const stacked = landing !== null && landing.length > 1;
  const cannotLand = gt`Every layer being merged must be open, ready for review and not a release.`;

  const layerNumbers = (heads: ReadonlyArray<PullRequestStackHead>) =>
    new Intl.ListFormat(locale, { type: "conjunction" }).format(
      heads.map((head) => `#${head.number}`),
    );

  const editBody = (layer: Layer, body: string): Step[] =>
    body === layer.detail.body
      ? []
      : [
          {
            label: gt`Update the description`,
            run: () => update({ environmentId, input: { ...layer.reference, body } }),
          },
        ];
  const addLabels = (layer: Layer, names: ReadonlyArray<string>): Step[] => {
    const missing = names.filter(
      (name) => !layer.detail.labels.some((label) => label.name === name),
    );
    return missing.length === 0
      ? []
      : [
          {
            label: gt`${plural(
              { count: missing.length },
              {
                "=1": part`Add the ${{ labels: missing.join(", ") }} label`,
                other: part`Add the ${{ labels: missing.join(", ") }} labels`,
              },
            )}`,
            run: () =>
              setLabels({
                environmentId,
                input: { ...layer.reference, labels: missing, applied: true },
              }),
          },
        ];
  };
  const enableRebaseAutoMerge = (heads: ReadonlyArray<PullRequestStackHead> | null): Step => ({
    label: gt`Enable rebase auto-merge`,
    run: () =>
      runAction({
        environmentId,
        input: {
          ...reference,
          action: "enable-auto-merge",
          mergeMethod: "rebase",
          // GitHub refuses to arm a stacked pull request without its stack.
          ...(stack === null || heads === null
            ? {}
            : {
                stackNumber: stack.number,
                expectedStackHeads: heads,
                ...mergeHeadPin("enable-auto-merge", shownHeadSha),
              }),
        },
      }),
  });

  const stopAt = (flow: Flow, step: string, description: string) => {
    setRunning(null);
    onActed();
    toastManager.add({
      type: "error",
      title: gt`${{ flow: flowName[flow] }} stopped at: ${{ step }}`,
      description,
    });
  };

  const runSteps = async (flow: Flow, steps: ReadonlyArray<Step>): Promise<boolean> => {
    setRunning(flow);
    for (const step of steps) {
      const result = await step.run();
      if (result._tag === "Failure") {
        stopAt(
          flow,
          step.label,
          readableFailure(
            squashAtomCommandFailure(result),
            gt`The host refused it. The steps before it are done. Run it again to finish.`,
          ),
        );
        return false;
      }
    }
    setRunning(null);
    onActed();
    return true;
  };

  const runChecklist = async (risk: ChecklistRisk | null) => {
    // Copy before the first await: browsers allow clipboard writes only close to the click.
    const link = `rfr - ${detail.url}`;
    const heads =
      stack === null
        ? null
        : stackLayersLandingWith(stack, reference.number, { markedReady: true });
    const arms = allowsAutoMerge(detail.headBranch) && detail.autoMergeEnabled !== true;
    const copied = await writeTextToClipboard(link, namedClipboardTarget("review link")).catch(
      () => false,
    );
    const done = await runSteps("checklist", [
      ...editBody(
        shown,
        completeRequesterChecklist(detail.body, { headBranch: detail.headBranch, risk }),
      ),
      ...addLabels(shown, ["merge", "skip-strict"]),
      ...(detail.isDraft
        ? [
            {
              label: gt`Mark ready for review`,
              run: () => runAction({ environmentId, input: { ...reference, action: "ready" } }),
            },
          ]
        : []),
      ...(arms && (stack === null || heads !== null) ? [enableRebaseAutoMerge(heads)] : []),
    ]);
    if (done && arms && stack !== null && heads === null) {
      stopAt("checklist", enableRebaseAutoMerge(heads).label, cannotLand);
    } else if (done) {
      toastManager.add({
        type: "success",
        title: gt`PR checklist done`,
        description: copied ? gt`Copied "${{ link }}"` : gt`Could not copy the review link.`,
      });
    }
  };

  const readLayer = async ({ number, headSha }: PullRequestStackHead) => {
    const layer = { ...reference, number };
    const [layerDetail, activity] = await Promise.all([
      readDetail({ environmentId, input: { ...layer, allowStale: false } }),
      readActivity({ environmentId, input: layer }),
    ]);
    if (layerDetail._tag === "Failure") return layerDetail;
    if (activity._tag === "Failure") return activity;
    return { reference: layer, detail: layerDetail.value, activity: activity.value, headSha };
  };

  /** Reads every layer before the first write, so one that cannot be approved changes nothing. */
  const readLayers = async (heads: ReadonlyArray<PullRequestStackHead>) => {
    const below = heads.slice(0, -1);
    const read = await Promise.all(below.map(readLayer));
    const layers: Layer[] = [];
    for (const [index, layer] of read.entries()) {
      const step = `#${below[index]!.number}`;
      if ("_tag" in layer) {
        stopAt(
          "approve",
          step,
          readableFailure(
            squashAtomCommandFailure(layer),
            gt`Could not read this pull request. Nothing was changed.`,
          ),
        );
        return null;
      }
      if (approvalOf(layer) === "blocked") {
        stopAt(
          "approve",
          step,
          gt`You cannot approve this pull request, and nobody else has. Nothing was changed.`,
        );
        return null;
      }
      layers.push(layer);
    }
    return [...layers, shown];
  };

  const approve = (layer: Layer): Step[] => [
    ...editBody(layer, completeReviewerChecklist(layer.detail.body)),
    ...(approvalOf(layer) === "needed"
      ? [
          {
            label: gt({ context: "verb, approve a pull request" })`Approve`,
            run: () =>
              submitReview({
                environmentId,
                input: {
                  ...layer.reference,
                  ...(layer.headSha === undefined ? {} : { expectedHeadSha: layer.headSha }),
                  verdict: "approve",
                  body: "LGTM.",
                  comments: [],
                },
              }),
          },
        ]
      : []),
  ];

  const approveAndMerge = async (choice: MergeChoice) => {
    setRunning("approve");
    const layers = landing === null ? [shown] : await readLayers(landing);
    if (layers === null) return;
    const named = (layer: Layer, steps: ReadonlyArray<Step>) =>
      layers.length === 1
        ? steps
        : steps.map((step) => ({ ...step, label: `${step.label} (#${layer.reference.number})` }));
    const done = await runSteps("approve", [
      ...layers.flatMap((layer) => named(layer, approve(layer))),
      // The queue lands a stack one layer at a time and arms each itself.
      ...(detail.autoMergeEnabled === true || (landing !== null && choice.target === "queue")
        ? []
        : [enableRebaseAutoMerge(landing)]),
      // Lowest first: the queue denies a layer whose lower neighbour is not queued.
      ...layers.flatMap((layer, index) =>
        named(
          layer,
          addLabels(layer, [
            choice.target,
            ...(index === 0 && choice.priority !== undefined ? [choice.priority] : []),
          ]),
        ),
      ),
    ]);
    if (done) {
      toastManager.add({
        type: "success",
        title: gt`Approved: ${{ choice: messages(choice.label) }}`,
        ...(stacked ? { description: layerNumbers(landing) } : {}),
      });
    }
  };

  const checklistLabel = running === "checklist" ? gt`Running checklist...` : flowName.checklist;
  const approveLabel = running === "approve" ? gt`Approving...` : flowName.approve;
  const checklistContent = (
    <>
      <ListChecksIcon aria-hidden className="size-3.5" />
      <span className="@max-[35rem]/pr-header:hidden">{checklistLabel}</span>
    </>
  );

  return (
    <>
      {isAuthor && hasRiskField(detail.body) ? (
        <Menu>
          <MenuTrigger
            disabled={disabled}
            render={
              <Button size="xs" variant="outline" aria-label={checklistLabel}>
                {checklistContent}
                <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
              </Button>
            }
          />
          <MenuPopup align="end" side="bottom">
            <MenuGroup>
              <MenuGroupLabel>
                <T>Final assessed risk</T>
              </MenuGroupLabel>
              {CHECKLIST_RISKS.map((risk) => (
                <MenuItem key={risk} onClick={() => void runChecklist(risk)}>
                  {risk}
                </MenuItem>
              ))}
              <MenuItem onClick={() => void runChecklist(null)}>
                <T>Keep as is</T>
              </MenuItem>
            </MenuGroup>
          </MenuPopup>
        </Menu>
      ) : isAuthor ? (
        <Button
          size="xs"
          variant="outline"
          disabled={disabled}
          aria-label={checklistLabel}
          onClick={() => void runChecklist(null)}
        >
          {checklistContent}
        </Button>
      ) : null}
      {canApprove ? (
        <Menu>
          <MenuTrigger
            disabled={disabled}
            render={
              <Button size="xs" variant="outline" aria-label={approveLabel}>
                <PullRequestGlyph.merged aria-hidden className="size-3.5" />
                <span className="@max-[35rem]/pr-header:hidden">{approveLabel}</span>
                <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
              </Button>
            }
          />
          <MenuPopup align="end" side="bottom">
            {stack !== null && landing === null ? (
              <p className="px-2 py-1 text-xs text-muted-foreground">{cannotLand}</p>
            ) : (
              <MenuGroup>
                {stacked ? (
                  <MenuGroupLabel>
                    {gt`Approves and merges ${{ numbers: layerNumbers(landing) }}`}
                  </MenuGroupLabel>
                ) : null}
                {MERGE_CHOICES.map((choice) => (
                  <MenuItem key={choice.detail} onClick={() => void approveAndMerge(choice)}>
                    <span className="flex min-w-0 flex-col">
                      <span>{messages(choice.label)}</span>
                      <span className="text-xs text-muted-foreground">
                        {messages(stacked ? (choice.stackDetail ?? choice.detail) : choice.detail)}
                      </span>
                    </span>
                  </MenuItem>
                ))}
              </MenuGroup>
            )}
          </MenuPopup>
        </Menu>
      ) : null}
    </>
  );
}
