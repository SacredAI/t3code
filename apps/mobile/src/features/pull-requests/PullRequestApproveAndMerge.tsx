import { useAtomRefresh } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { MERGE_CHOICES, type MergeChoice } from "@t3tools/client-runtime/pull-request-checklist";
import {
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { PullRequestDetail } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { part, plural, useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { View } from "react-native";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { composerPullRequests } from "../../state/pull-requests";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { approveAndMergeSteps, type ApproveAndMergeStep } from "./PullRequestApproveAndMerge.logic";
import { PullRequestGlyph } from "./pullRequestGlyphs";
import { pullRequestTarget, type PullRequestParams } from "./usePullRequestDiff";
import { usePullRequestPermissions } from "./usePullRequestPermissions";

/** The web header's Approve & merge: checklist, approval, rebase auto-merge, then labels. */
export function PullRequestApproveAndMerge(props: {
  readonly pr: PullRequestDetail;
  readonly params: PullRequestParams;
  /** The description on screen, with ticks the host has not confirmed yet. */
  readonly body: string;
}) {
  const { pr, body } = props;
  const gt = useGT();
  const m = useMessages();
  const target = pullRequestTarget(props.params);
  const permissions = usePullRequestPermissions(props.params, pr);
  const activity = useEnvironmentQuery(composerPullRequests.activity(target)).data;
  const update = useAtomCommand(composerPullRequests.update, { reportFailure: false });
  const submitReview = useAtomCommand(composerPullRequests.submitReview, { reportFailure: false });
  const runAction = useAtomCommand(composerPullRequests.runAction, { reportFailure: false });
  const setLabels = useAtomCommand(composerPullRequests.setLabels, { reportFailure: false });
  const refreshDetail = useAtomRefresh(composerPullRequests.detail(target));
  const refreshActivity = useAtomRefresh(composerPullRequests.activity(target));
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);

  // GitHub refuses approvals from the author.
  if (!permissions.verdicts.includes("approve")) return null;

  const labelFor = (step: ApproveAndMergeStep): string => {
    switch (step.kind) {
      case "description":
        return gt`Update the description`;
      case "approve":
        return gt({ context: "verb, approve a pull request" })`Approve`;
      case "auto-merge":
        return gt`Enable rebase auto-merge`;
      case "labels":
        return gt`${plural(
          { count: step.labels.length },
          {
            "=1": part`Add the ${{ labels: step.labels.join(", ") }} label`,
            other: part`Add the ${{ labels: step.labels.join(", ") }} labels`,
          },
        )}`;
    }
  };
  const run = (step: ApproveAndMergeStep): Promise<AtomCommandResult<unknown, unknown>> => {
    // Approve and merge the head on screen; the host refuses one that moved.
    const reviewed = {
      ...target.input,
      ...(pr.headSha ? { expectedHeadSha: pr.headSha } : {}),
    };
    switch (step.kind) {
      case "description":
        return update({ ...target, input: { ...target.input, body: step.body } });
      case "approve":
        return submitReview({
          ...target,
          input: { ...reviewed, verdict: "approve", body: "LGTM.", comments: [] },
        });
      case "auto-merge":
        return runAction({
          ...target,
          input: { ...reviewed, action: "enable-auto-merge", mergeMethod: "rebase" },
        });
      case "labels":
        return setLabels({
          ...target,
          input: { ...target.input, labels: step.labels, applied: true },
        });
    }
  };

  const perform = async (choice: MergeChoice) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    for (const step of approveAndMergeSteps(pr, activity, body, choice)) {
      const result = await run(step);
      if (!AsyncResult.isFailure(result)) continue;
      const cause = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`Approve & merge stopped at: ${{ step: labelFor(step) }}`,
        cause instanceof Error
          ? (errorDisplayMessage(cause, m) ?? cause.message)
          : gt`The host refused it. The steps before it are done. Run it again to finish.`,
      );
      break;
    }
    refreshDetail();
    refreshActivity();
    pending.current = false;
    setBusy(false);
  };

  const disabled = busy || !permissions.canWrite;
  return (
    <View className="px-3 pb-3" pointerEvents={disabled ? "none" : "auto"}>
      <Menu
        title={gt`Approve & merge`}
        actions={MERGE_CHOICES.map((choice) => ({
          id: choice.labels.join(","),
          title: m(choice.label),
          subtitle: m(choice.detail),
        }))}
        onPressAction={({ nativeEvent }) => {
          const choice = MERGE_CHOICES.find(({ labels }) => labels.join(",") === nativeEvent.event);
          if (choice) void perform(choice);
        }}
      >
        <View pointerEvents="none">
          <Button
            label={busy ? gt`Approving...` : gt`Approve & merge`}
            icon={PullRequestGlyph.merged}
            fullWidth
            loading={busy}
            disabled={!permissions.canWrite}
            onPress={() => {}}
          />
        </View>
      </Menu>
    </View>
  );
}
