import { projectCommitUrl } from "@t3tools/client-runtime/change-request-links";
import { reviewCommitSelection } from "@t3tools/client-runtime/state/review";
import type { RepositoryIdentity, ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, part, plural, useGT, useMessages } from "gt-react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";

import { useOpenLink } from "~/browser/useOpenLink";
import {
  type DiffPanelSelection,
  selectThreadDiffPanelSelection,
  useDiffPanelStore,
} from "~/diffPanelStore";
import { Button } from "../ui/button";
import { DropdownMenuItem } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { type BranchCommitsTarget, useBranchCommits } from "./useBranchCommits";

function CommitStepButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      label={label}
      render={
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={label}
          disabled={disabled}
          onClick={onClick}
        />
      }
    >
      {children}
    </SharedTooltipTrigger>
  );
}

export function useCommitNavigation({
  target,
  selection,
  threadRef,
  panelThreadRef,
  repositoryPath,
  commitLinkIdentity,
}: {
  target: BranchCommitsTarget | null;
  selection: Extract<DiffPanelSelection, { kind: "commit" }> | null;
  threadRef: ScopedThreadRef | null;
  panelThreadRef: ScopedThreadRef | null;
  repositoryPath: string | null;
  commitLinkIdentity: RepositoryIdentity | null | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const selectedCommitSha = selection?.sha ?? null;
  const selectedCommitFromSha = selection?.fromSha ?? null;
  const branchCommitList = useBranchCommits(
    target,
    selectedCommitFromSha ?? selectedCommitSha,
    messages,
  );
  const branchCommits = branchCommitList.commits;
  const range = reviewCommitSelection(
    branchCommits?.commits ?? [],
    selectedCommitSha,
    selectedCommitFromSha,
  );
  const { olderCommitSha, newerCommitSha, selectedRangeCount } = range;
  const canStepToOlderCommit =
    olderCommitSha !== undefined ||
    (range.hasOldest && branchCommitList.canLoadMore && !branchCommitList.isLoadingMore);

  const selectedCommitRangeLabel =
    selectedCommitFromSha === null
      ? null
      : selectedRangeCount !== null
        ? gt`${plural(
            { count: selectedRangeCount },
            {
              one: part`${{ count: selectedRangeCount }} commit`,
              other: part`${{ count: selectedRangeCount }} commits`,
            },
          )}`
        : gt`Commit range`;
  const selectedCommitValue =
    selectedCommitSha !== null && selectedCommitFromSha === null
      ? `commit:${selectedCommitSha}`
      : "";
  const openLink = useOpenLink(threadRef);
  // A SHA link goes to the code host; it must not route back into this pane's commit selection.
  const openCommitUrl = (event: MouseEvent<HTMLElement>, url: string) => {
    event.stopPropagation();
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1)
      return;
    event.preventDefault();
    void openLink(url, { event });
  };
  const selectCommit = (sha: string, fromSha?: string) => {
    if (!panelThreadRef) return;
    useDiffPanelStore.getState().selectCommit(panelThreadRef, sha, repositoryPath, fromSha);
  };
  const stepToOlderCommit = async () => {
    if (!panelThreadRef || selectedCommitSha === null) return;
    if (olderCommitSha !== undefined) return selectCommit(olderCommitSha);
    const oldest = selectedCommitFromSha ?? selectedCommitSha;
    const loaded = await branchCommitList.loadMore();
    const current = selectThreadDiffPanelSelection(useDiffPanelStore.getState(), panelThreadRef);
    if (
      !loaded ||
      current.kind !== "commit" ||
      current.sha !== selectedCommitSha ||
      (current.fromSha ?? null) !== selectedCommitFromSha
    )
      return;
    const { olderCommitSha: older } = reviewCommitSelection(loaded.commits, oldest, null);
    if (older) selectCommit(older);
  };

  const selectCommitFromMenu = (value: string, event?: Event) => {
    const sha = value.slice("commit:".length);
    const extended =
      event && "shiftKey" in event && event.shiftKey === true ? range.extendTo(sha) : null;
    if (extended) selectCommit(extended.sha, extended.fromSha);
    else if (value === selectedCommitValue && panelThreadRef) {
      useDiffPanelStore.getState().selectGitScope(panelThreadRef, "branch");
    } else selectCommit(sha);
  };

  const renderCommitSha = (sha: string) => {
    const url = projectCommitUrl(commitLinkIdentity, sha);
    return url ? (
      <SharedTooltipTrigger
        label={url}
        render={
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 font-mono text-xs text-muted-foreground underline underline-offset-4"
            onClick={(event) => openCommitUrl(event, url)}
          />
        }
      >
        {sha.slice(0, 7)}
      </SharedTooltipTrigger>
    ) : (
      <span className="shrink-0 font-mono text-xs text-muted-foreground">{sha.slice(0, 7)}</span>
    );
  };

  return {
    rangeLabel: selectedCommitRangeLabel,
    value: selectedCommitValue,
    list: branchCommitList,
    isSelected: range.includes,
    selectFromMenu: selectCommitFromMenu,
    openCommitUrl,
    header:
      selectedCommitSha !== null ? (
        <>
          {selectedCommitFromSha !== null ? (
            // Too narrow for both SHAs, keep the step buttons reachable; the menu lists the SHAs.
            <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground @max-[16rem]/diff-refs:hidden">
              {renderCommitSha(selectedCommitFromSha)}
              <span aria-hidden>–</span>
              {renderCommitSha(selectedCommitSha)}
            </span>
          ) : (
            renderCommitSha(selectedCommitSha)
          )}
          <div className="-ms-2 flex shrink-0 items-center">
            <CommitStepButton
              label={gt`Older commit`}
              disabled={!canStepToOlderCommit}
              onClick={() => void stepToOlderCommit()}
            >
              <ChevronLeftIcon />
            </CommitStepButton>
            <CommitStepButton
              label={gt`Newer commit`}
              disabled={newerCommitSha === undefined}
              onClick={() => {
                if (newerCommitSha !== undefined) selectCommit(newerCommitSha);
              }}
            >
              <ChevronRightIcon />
            </CommitStepButton>
          </div>
        </>
      ) : null,
    paging: branchCommitList.isLoadingMore ? (
      <DropdownMenuItem disabled>
        <T>Loading older commits...</T>
      </DropdownMenuItem>
    ) : branchCommitList.canLoadMore ? (
      <DropdownMenuItem closeOnClick={false} onClick={() => void branchCommitList.loadMore()}>
        <T>Load older commits</T>
      </DropdownMenuItem>
    ) : branchCommitList.serverCannotPage ? (
      <DropdownMenuItem disabled>
        <T>Update T3 Code on the machine running this project to load older commits.</T>
      </DropdownMenuItem>
    ) : null,
  };
}
