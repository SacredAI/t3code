import { useAtomValue } from "@effect/atom-react";
import {
  formatCompactRelativeTime,
  formatRelativeTimeLabel,
} from "@t3tools/client-runtime/relative-time";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { T, useGT, useMessages } from "gt-react";
import { ChevronRightIcon, ListOrderedIcon } from "lucide-react";
import { memo, useState } from "react";

import { useDocumentVisible } from "../../hooks/useDocumentVisible";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useThreadRouteRef } from "../../hooks/useThreadRouteTarget";
import { useOpenChangeRequestLink } from "../../lib/openPullRequestLink";
import { useProjects } from "../../state/entities";
import { useConnectedEnvironmentIds, usePrimaryEnvironmentId } from "../../state/environments";
import { usePagePanelRef } from "../../state/pagePanel";
import { pullRequestEnvironment } from "../../state/pullRequests";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { textDirection } from "../../textDirection";
import type { Project } from "../../types";
import { preloadPullRequestDetailPanel } from "../chat/rightPanelSurfacePreload";
import { readableFailure } from "../pullRequest/pullRequestDetail.logic";
import { InlineButton } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenuButton, SidebarMenuItem, useSidebarMobile } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";

import type { LabelQueue } from "@t3tools/contracts/labelQueue";
import {
  queueActions,
  queueState,
  queueTarget,
  supportsLabelQueue,
  type QueueEntry,
} from "@t3tools/shared/endlaQueue";

const STALE_MS = 5 * 60_000;

export const SidebarMergeQueue = memo(function SidebarMergeQueue() {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const connected = useConnectedEnvironmentIds();
  const projects = useProjects().filter(
    ({ environmentId, repositoryIdentity }) =>
      connected.includes(environmentId) &&
      supportsLabelQueue(repositoryIdentity?.provider, repositoryIdentity?.canonicalKey),
  );
  const project =
    projects.find(({ environmentId }) => environmentId === primaryEnvironmentId) ?? projects[0];
  if (!project) return null;
  const label = gt`Merge queue`;
  return (
    <SidebarMenuItem className="min-w-0 *:max-w-full">
      <Popover open={open} onOpenChange={setOpen}>
        <SharedTooltipTrigger
          render={
            <PopoverTrigger
              render={<SidebarMenuButton size="icon" type="button" aria-label={label} />}
            />
          }
          label={label}
        >
          <ListOrderedIcon />
        </SharedTooltipTrigger>
        <PopoverPopup side="top" align="start" padding="compact" width="lg">
          <MergeQueue
            project={project}
            onOpened={() => {
              setOpen(false);
              if (isMobile) setOpenMobile(false);
            }}
          />
        </PopoverPopup>
      </Popover>
    </SidebarMenuItem>
  );
});

function MergeQueue({ project, onOpened }: { project: Project; onOpened: () => void }) {
  const gt = useGT();
  const visible = useDocumentVisible();
  const query = useEnvironmentQuery(
    visible
      ? pullRequestEnvironment.labelQueue({
          environmentId: project.environmentId,
          input: { projectId: project.id },
        })
      : null,
  );
  const { data } = query;
  return (
    <>
      <div className="flex items-baseline justify-between gap-3">
        <PopoverTitle>
          <T>Merge queue</T>
        </PopoverTitle>
        {data?.lastChange ? <LastChange at={data.lastChange} data={data} /> : null}
      </div>
      {query.error ? (
        <p role="alert" className="mt-2 text-xs wrap-anywhere text-muted-foreground">
          {readableFailure(query.error, query.error)}{" "}
          <InlineButton disabled={query.isPending} onClick={query.refresh}>
            <T>Retry</T>
          </InlineButton>
        </p>
      ) : data ? (
        <QueueRows project={project} data={data} refresh={query.refresh} onOpened={onOpened} />
      ) : (
        <div role="status" aria-label={gt`Loading…`} className="mt-3 mb-1 flex flex-col gap-3">
          <Skeleton className="h-4 w-4/5" />
          <Skeleton className="h-4 w-3/5" />
          <Skeleton className="h-4 w-2/3" />
        </div>
      )}
    </>
  );
}

function LastChange({ at, data }: { at: string; data: LabelQueue }) {
  const gt = useGT();
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const { ordered, requests } = queueState(data.entries);
  const waiting = requests.length > 0 || ordered.some((row) => row.request);
  const stale = waiting && now - Date.parse(at) >= STALE_MS;
  return (
    <span className={stale ? "text-2xs text-warning-foreground" : "text-2xs text-muted-foreground"}>
      {gt`Last change ${{ age: formatRelativeTimeLabel(at, m, now) }}`}
    </span>
  );
}

function QueueRows({
  project,
  data,
  refresh,
  onOpened,
}: {
  project: Project;
  data: LabelQueue;
  refresh: () => void;
  onOpened: () => void;
}) {
  const gt = useGT();
  const [writing, setWriting] = useState(false);
  const setLabels = useAtomCommand(pullRequestEnvironment.setLabels, { reportFailure: false });
  const permitted = useAtomValue(
    pullRequestEnvironment.setLabels.permissionAtom(project.environmentId),
  );
  const threadRef = useThreadRouteRef();
  const pageRef = usePagePanelRef();
  const openPullRequest = useOpenChangeRequestLink(
    undefined,
    threadRef ?? pageRef ?? undefined,
    project.id,
  );
  const { ordered, requests, attention, held, changing } = queueState(data.entries);
  const canAct = permitted && data.canLabel && !data.incomplete && !changing;

  const addLabel = async (number: number, label: string) => {
    setWriting(true);
    const result = await setLabels({
      environmentId: project.environmentId,
      input: { ...queueTarget, projectId: project.id, number, labels: [label], applied: true },
    });
    setWriting(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not add ${{ label }} to #${{ number }}`,
        description: readableFailure(
          squashAtomCommandFailure(result),
          gt`The host refused it. Check that you have triage access on this repository.`,
        ),
      });
    }
    refresh();
  };
  const actionFor = (row: QueueEntry) => {
    if (!canAct || row.request) return null;
    if (row.place === null) {
      return {
        label: row.reasons.length
          ? gt`Retry`
          : gt({ context: "verb, add a pull request to the merge queue" })`Queue`,
        add: queueActions.queue,
      };
    }
    return row.place > 2 ? { label: gt`Move next`, add: queueActions.next } : null;
  };

  const waiting = [...ordered, ...requests];
  const list = (rows: readonly QueueEntry[]) => (
    <ul>
      {rows.map((row) => {
        const action = actionFor(row);
        return (
          <li key={row.number} className="flex items-center gap-2.5 px-3 py-1.5 hover:bg-accent/50">
            {row.place !== null || row.request ? (
              <span className="w-4 shrink-0 text-center font-mono text-xs tabular-nums text-muted-foreground">
                {row.places.join("/") || "–"}
              </span>
            ) : null}
            <a
              href={`https://${queueTarget.host}/${queueTarget.repository}/pull/${row.number}`}
              target="_blank"
              rel="noreferrer"
              className="min-w-0 flex-1 rounded-sm outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              onPointerEnter={preloadPullRequestDetailPanel}
              onFocus={preloadPullRequestDetailPanel}
              onClick={(event) => {
                const { href } = event.currentTarget;
                if (openPullRequest(event, href, undefined, project.environmentId)) onOpened();
              }}
            >
              <span className="block truncate text-sm" dir={textDirection(row.title)}>
                {row.title}
              </span>
              <span className="flex min-w-0 gap-1.5 text-2xs text-muted-foreground">
                <span className="font-mono">#{row.number}</span>
                <RowStatus
                  row={row}
                  front={data.front?.number === row.number ? data.front : null}
                />
              </span>
            </a>
            {action ? (
              <span className="shrink-0 text-xs">
                <InlineButton
                  tone="muted"
                  disabled={writing}
                  onClick={() => void addLabel(row.number, action.add)}
                >
                  {action.label}
                </InlineButton>
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
  return (
    <div className="-mx-3 mt-1.5 max-h-[min(28rem,60dvh)] overflow-y-auto">
      {data.incomplete || changing ? (
        <p role="status" className="px-3 py-1 text-xs text-warning-foreground">
          {changing ? gt`The order is changing.` : gt`Part of the queue could not be read.`}
        </p>
      ) : waiting.length === 0 ? (
        <p className="px-3 py-1 text-xs text-muted-foreground">
          <T>The queue is empty</T>
        </p>
      ) : null}
      {list(waiting)}
      {attention.length > 0 ? (
        <section>
          <h3 className="px-3 pt-3 pb-1 text-xs text-muted-foreground">{gt`Needs attention`}</h3>
          {list(attention)}
        </section>
      ) : null}
      {held.length > 0 ? (
        <Collapsible>
          <CollapsibleTrigger className="flex w-full items-center gap-1 px-3 pt-3 pb-1 text-xs text-muted-foreground hover:text-foreground data-panel-open:[&_svg]:rotate-90">
            {gt`Held · ${{ count: held.length }}`}
            <ChevronRightIcon aria-hidden className="size-3.5 transition-transform" />
          </CollapsibleTrigger>
          <CollapsiblePanel>{list(held)}</CollapsiblePanel>
        </Collapsible>
      ) : null}
    </div>
  );
}

function RowStatus({ row, front }: { row: QueueEntry; front: LabelQueue["front"] }) {
  const gt = useGT();
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  if (front) {
    const checks = front.checks ?? [];
    const failed = checks.find((check) => check.status === "failure");
    const passed = checks.filter((check) => check.status === "success").length;
    return (
      <>
        {failed ? (
          <span className="truncate text-destructive-foreground">
            {gt`${{ name: failed.name }} failed`}
          </span>
        ) : checks.length > 0 ? (
          <span className="truncate text-info-foreground">
            {gt`${{ passed }} of ${{ total: checks.length }} required checks passed`}
          </span>
        ) : null}
        {front.since ? (
          <span className="ms-auto shrink-0 tabular-nums">
            {formatCompactRelativeTime(front.since, m, now)}
          </span>
        ) : null}
      </>
    );
  }
  if (row.request) {
    return (
      <span className="text-info-foreground">
        {gt({ context: "a place in the merge queue was asked for" })`Requested`}
      </span>
    );
  }
  if (row.place !== null) return null;
  return row.reasons.map(({ failed, reason }) => {
    const why = reason?.replaceAll("-", " ");
    return (
      <span
        key={`${failed}:${reason}`}
        className={
          failed ? "truncate text-destructive-foreground" : "truncate text-warning-foreground"
        }
      >
        {failed ? gt`Failed` : gt`Denied`}
        {why ? ` · ${why}` : null}
      </span>
    );
  });
}
