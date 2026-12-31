import {
  agentBoardView,
  type AgentBoardMachine,
  type AgentBoardSection,
} from "@t3tools/client-runtime/agent-board-status";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Link } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { ServerIcon } from "lucide-react";

import { isElectron } from "~/env";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { agentBoardEnvironment } from "../../state/agentBoard";
import { useAgentBoardEnvironmentId, useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { PageEmptyState } from "../PageEmptyState";
import { WorkspaceBreadcrumb, WorkspaceBreadcrumbItem } from "../WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";

function Machines({ machines }: { readonly machines: ReadonlyArray<AgentBoardMachine> }) {
  const gt = useGT();
  return (
    <section className="flex flex-col gap-1">
      <h2 className="flex flex-wrap items-baseline gap-x-3 text-sm font-medium">
        <T>Machines</T>
        <span className="flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
          <span aria-hidden className="h-2 w-2.5 rounded-xs bg-primary" />
          <T context="processor cores in use on a machine">in use</T>
          <span aria-hidden className="ms-1.5 h-2 w-2.5 rounded-xs bg-primary/35" />
          <T context="processor cores reserved on a machine">reserved</T>
        </span>
      </h2>
      <ul className="divide-y divide-border/60">
        {machines.map((machine) => (
          <li
            key={machine.name}
            className={cn(
              "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 py-2.5 sm:grid-cols-[11rem_minmax(0,1fr)_auto]",
              machine.quiet && "opacity-60",
            )}
          >
            <div className="min-w-0">
              <div className="truncate text-sm">{machine.name}</div>
              <div className="text-xs text-muted-foreground">{machine.cores}</div>
            </div>
            <div className="order-last col-span-full min-w-0 sm:order-none sm:col-span-1">
              {machine.quiet ? null : (
                <div
                  role="img"
                  aria-label={gt`${{ busy: Math.round(machine.busy * 100) }}% in use, ${{ reserved: Math.round(machine.reserved * 100) }}% reserved`}
                  className="relative h-2 overflow-hidden rounded-full bg-muted"
                >
                  <div
                    className="absolute inset-y-0 start-0 bg-primary/35"
                    style={{ width: `${machine.reserved * 100}%` }}
                  />
                  <div
                    className="absolute inset-y-0 start-0 bg-primary"
                    style={{ width: `${machine.busy * 100}%` }}
                  />
                </div>
              )}
              <div className="mt-1 text-xs text-muted-foreground wrap-anywhere">
                {machine.detail}
              </div>
            </div>
            {machine.quiet ? null : (
              <div className="text-end tabular-nums">
                <div className="text-sm">{machine.free}</div>
                <div
                  className={cn(
                    "text-xs",
                    machine.lowDisk ? "text-warning-foreground" : "text-muted-foreground",
                  )}
                >
                  {machine.disk}
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

function Section({ section }: { readonly section: AgentBoardSection }) {
  return (
    <section className="flex flex-col gap-1">
      <h2 className="flex items-baseline gap-2 text-sm font-medium">
        {section.title}
        <span className="text-xs font-normal text-muted-foreground tabular-nums">
          {section.rows.length}
        </span>
      </h2>
      {section.rows.length === 0 ? (
        <p className="py-2 text-sm text-muted-foreground">{section.empty}</p>
      ) : (
        <ul className="divide-y divide-border/60">
          {section.rows.map((row) => (
            <li key={row.key} className="flex items-center gap-4 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="text-sm wrap-anywhere">{row.title}</div>
                <div className="text-xs text-muted-foreground wrap-anywhere">{row.detail}</div>
              </div>
              {row.aside === null ? null : (
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                  {row.aside}
                </span>
              )}
              {row.thread === null ? null : (
                <Button
                  size="sm"
                  variant="outline"
                  render={<Link to="/$environmentId/$threadId" params={row.thread} />}
                >
                  <T>Open thread</T>
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Board({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const { environments } = useEnvironments();
  const status = useEnvironmentQuery(agentBoardEnvironment.status({ environmentId, input: {} }));
  if (status.data === null) {
    return status.error === null ? (
      <p role="status" className="text-sm text-muted-foreground">
        <T>Loading the board…</T>
      </p>
    ) : (
      <div role="alert" className="flex flex-col items-start gap-3 text-sm">
        <p>{status.error}</p>
        <Button size="sm" variant="outline" onClick={status.refresh}>
          <T>Try again</T>
        </Button>
      </div>
    );
  }
  const { machines, sections } = agentBoardView(
    status.data,
    environments.map((environment) => environment.environmentId),
    m,
  );
  const [questions, ...rest] = sections;
  return (
    <>
      {status.error === null ? null : (
        <p role="alert" className="text-sm text-warning-foreground">
          <T>The board could not be refreshed. This is the last answer.</T>
        </p>
      )}
      {questions === undefined ? null : <Section section={questions} />}
      <Machines machines={machines} />
      {rest.map((section) => (
        <Section key={section.id} section={section} />
      ))}
    </>
  );
}

/** What agents on every machine are doing: read only, with a way into the user's own threads. */
export function AgentBoardPage() {
  const gt = useGT();
  const environmentId = useAgentBoardEnvironmentId();
  return (
    <SidebarInset
      {...workspaceAreaProps("agent-board", 1)}
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <WorkspacePageHeader electron={isElectron} className="border-b">
          <WorkspaceBreadcrumb ariaLabel={gt`Agent board breadcrumb`} className="flex-1">
            <WorkspaceBreadcrumbItem current>
              <h1 className="truncate">
                <T>Agent board</T>
              </h1>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
        </WorkspacePageHeader>
        <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 p-4 sm:p-6">
            {environmentId === null ? (
              <PageEmptyState
                className="py-16"
                icon={<ServerIcon />}
                title={gt`No agent board`}
                description={gt`None of the connected environments has an agent board.`}
              />
            ) : (
              <Board environmentId={environmentId} />
            )}
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}
