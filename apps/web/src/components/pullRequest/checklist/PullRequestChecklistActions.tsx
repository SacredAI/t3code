import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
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
import { readableFailure } from "../pullRequestDetail.logic";
import { PullRequestGlyph } from "../pullRequestIcons";
import {
  approvalOf,
  approveMergeSteps,
  CHECKLIST_RISKS,
  type ChecklistRisk,
  checklistSteps,
  hasRiskField,
  MERGE_CHOICES,
  type MergeChoice,
  offersApproval,
  offersChecklist,
  type PullRequestLayer,
  type PullRequestStep,
  stackLayersLandingWith,
} from "@t3tools/shared/pullRequestChecklist";

import { MERGE_CHOICE_COPY } from "./mergeChoices";

type Flow = "checklist" | "approve";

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
  const isAuthor = offersChecklist(detail);
  const canApprove = offersApproval(detail);
  const disabled = !canWrite || running !== null || stackPending;
  const shown: PullRequestLayer = { reference, detail, activity: detail, headSha: shownHeadSha };
  const landing = stack === null ? null : stackLayersLandingWith(stack, reference.number);
  const stacked = landing !== null && landing.length > 1;
  const cannotLand = gt`Every layer being merged must be open, ready for review and not a release.`;

  const layerNumbers = (heads: ReadonlyArray<PullRequestStackHead>) =>
    new Intl.ListFormat(locale, { type: "conjunction" }).format(
      heads.map((head) => `#${head.number}`),
    );

  const labelOf = (step: PullRequestStep): string => {
    switch (step.kind) {
      case "describe":
        return gt`Update the description`;
      case "label": {
        const { labels } = step.input;
        return gt`${plural(
          { count: labels.length },
          {
            "=1": part`Add the ${{ labels: labels.join(", ") }} label`,
            other: part`Add the ${{ labels: labels.join(", ") }} labels`,
          },
        )}`;
      }
      case "ready":
        return gt`Mark ready for review`;
      case "approve":
        return gt({ context: "verb, approve a pull request" })`Approve`;
      case "auto-merge":
        return gt`Enable rebase auto-merge`;
    }
  };
  const run = (step: PullRequestStep): Promise<AtomCommandResult<unknown, unknown>> => {
    switch (step.kind) {
      case "describe":
        return update({ environmentId, input: step.input });
      case "label":
        return setLabels({ environmentId, input: step.input });
      case "ready":
      case "auto-merge":
        return runAction({ environmentId, input: step.input });
      case "approve":
        return submitReview({ environmentId, input: step.input });
    }
  };

  const stopAt = (flow: Flow, step: string, description: string) => {
    setRunning(null);
    onActed();
    toastManager.add({
      type: "error",
      title: gt`${{ flow: flowName[flow] }} stopped at: ${{ step }}`,
      description,
    });
  };

  const runSteps = async (flow: Flow, steps: ReadonlyArray<PullRequestStep>): Promise<boolean> => {
    setRunning(flow);
    for (const step of steps) {
      const result = await run(step);
      if (result._tag === "Failure") {
        stopAt(
          flow,
          stacked && flow === "approve" && step.kind !== "auto-merge"
            ? `${labelOf(step)} (#${step.input.number})`
            : labelOf(step),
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
    const { steps, cannotLand: cannotArm } = checklistSteps(shown, stack, risk);
    const copied = await writeTextToClipboard(link, namedClipboardTarget("review link")).catch(
      () => false,
    );
    const done = await runSteps("checklist", steps);
    if (done && cannotArm) {
      stopAt("checklist", gt`Enable rebase auto-merge`, cannotLand);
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

  /** Reads every layer below before the first write, so one that cannot be approved changes nothing. */
  const readLayers = async (heads: ReadonlyArray<PullRequestStackHead>) => {
    const below = heads.slice(0, -1);
    const read = await Promise.all(below.map(readLayer));
    const layers: PullRequestLayer[] = [];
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
    return layers;
  };

  const approveAndMerge = async (choice: MergeChoice) => {
    setRunning("approve");
    const below = landing === null ? [] : await readLayers(landing);
    if (below === null) return;
    const done = await runSteps("approve", approveMergeSteps(below, shown, stack, choice));
    if (done) {
      toastManager.add({
        type: "success",
        title: gt`Approved: ${{ choice: messages(MERGE_CHOICE_COPY[choice].label) }}`,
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
                {MERGE_CHOICES.map((choice) => {
                  const copy = MERGE_CHOICE_COPY[choice];
                  return (
                    <MenuItem key={choice} onClick={() => void approveAndMerge(choice)}>
                      <span className="flex min-w-0 flex-col">
                        <span>{messages(copy.label)}</span>
                        <span className="text-xs text-muted-foreground">
                          {messages(stacked ? (copy.stackDetail ?? copy.detail) : copy.detail)}
                        </span>
                      </span>
                    </MenuItem>
                  );
                })}
              </MenuGroup>
            )}
          </MenuPopup>
        </Menu>
      ) : null}
    </>
  );
}
