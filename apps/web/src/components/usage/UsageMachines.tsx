import { useAtomValue } from "@effect/atom-react";
import {
  describeMachineLoad,
  selectMachines,
  type MachineLoad,
  type MachineLoadView,
} from "@t3tools/client-runtime/state/machine-load";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react";
import { TriangleAlertIcon, WrenchIcon } from "lucide-react";
import { useState } from "react";

import { useDocumentVisible } from "../../hooks/useDocumentVisible";
import { useScratchProject } from "../../hooks/useScratchProject";
import { formatBytes } from "../../lib/formatBytes";
import { cn } from "../../lib/utils";
import { machineLoads } from "../../state/machineLoad";
import { useEnvironmentScope } from "../../state/session";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const NOT_POLLING_ATOM = Atom.make<ReadonlyArray<MachineLoad>>([]).pipe(
  Atom.withLabel("usage:machines:not-polling"),
);

/** CPU, memory, disk and network on every selected machine, polled while the page is showing. */
export function UsageMachines({
  selectedEnvironmentIds,
}: {
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
}) {
  const gt = useGT();
  const machines = selectMachines(
    useAtomValue(useDocumentVisible() ? machineLoads.loadsAtom : NOT_POLLING_ATOM),
    selectedEnvironmentIds,
  );
  return (
    <ul aria-label={gt`Machines`} className="grid gap-3 md:grid-cols-2">
      {machines.map((machine) => (
        <MachineCard key={machine.environmentId} machine={machine} />
      ))}
    </ul>
  );
}

function MachineCard({ machine }: { readonly machine: MachineLoad }) {
  const m = useMessages();
  const { detail, warning, fixPrompt, gauges, network, note } = describeMachineLoad(
    machine,
    formatBytes,
    m,
  );
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4">
      <div className="flex min-h-5.5 min-w-0 items-center gap-2">
        <h2
          dir="auto"
          className={cn(
            "min-w-0 truncate text-sm font-medium",
            note === null ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {machine.label}
        </h2>
        <span className="shrink-0 text-xs text-muted-foreground">{detail}</span>
        {warning !== null ? (
          <Badge variant={warning.level === "severe" ? "error" : "warning"} className="ms-auto">
            <TriangleAlertIcon aria-hidden />
            {warning.label}
          </Badge>
        ) : null}
      </div>
      {note !== null ? <p className="text-xs text-muted-foreground">{note}</p> : null}
      {gauges.length > 0 ? (
        <div className="grid grid-cols-[auto_minmax(2rem,1fr)_auto] items-center gap-x-3 gap-y-2.5 text-xs">
          {gauges.map((gauge) => (
            <MachineGauge key={gauge.kind} gauge={gauge} />
          ))}
          {network !== null ? <MachineNetwork network={network} /> : null}
        </div>
      ) : null}
      {fixPrompt !== null ? (
        <FixMachineButton environmentId={machine.environmentId} prompt={fixPrompt} />
      ) : null}
    </li>
  );
}

function FixMachineButton(props: {
  readonly environmentId: EnvironmentId;
  readonly prompt: string;
}) {
  const gt = useGT();
  const { startScratchThread } = useScratchProject();
  const allowed = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const [opening, setOpening] = useState(false);
  if (!allowed) return null;
  return (
    <Button
      size="xs"
      variant="outline"
      className="self-start"
      disabled={opening}
      onClick={() => {
        setOpening(true);
        void startScratchThread(props.environmentId, props.prompt).finally(() => setOpening(false));
      }}
    >
      <WrenchIcon />
      {gt`Fix in a thread`}
    </Button>
  );
}

function MachineGauge({ gauge }: { readonly gauge: MachineLoadView["gauges"][number] }) {
  const { label, value, usedPercent, level } = gauge;
  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={usedPercent ?? 0}
      aria-valuetext={value}
      className="col-span-3 grid grid-cols-subgrid items-center"
    >
      <span className="text-muted-foreground">{label}</span>
      <span className="relative h-1 rounded-full bg-muted-foreground/20 forced-colors:outline">
        {usedPercent !== null && usedPercent > 0 ? (
          <span
            className={cn(
              "absolute inset-y-0 start-0 rounded-full forced-colors:bg-[Highlight]",
              level === "severe"
                ? "bg-error"
                : level === "elevated"
                  ? "bg-warning"
                  : "bg-muted-foreground",
            )}
            style={{ width: `max(${usedPercent}%, 6px)` }}
          />
        ) : null}
      </span>
      <span className="min-w-28 text-end text-foreground tabular-nums">{value}</span>
    </div>
  );
}

function MachineNetwork({
  network: { label, link, value, spokenValue },
}: {
  readonly network: NonNullable<MachineLoadView["network"]>;
}) {
  return (
    <div className="col-span-3 grid grid-cols-subgrid items-baseline">
      <span className="text-muted-foreground">{label}</span>
      {/* Spans the bar's column, so a changing rate never resizes the bars above. */}
      <span className="col-span-2 flex min-w-0 flex-wrap gap-x-3">
        <span className="text-muted-foreground">{link}</span>
        <span aria-hidden className="ms-auto whitespace-pre text-foreground tabular-nums">
          {value}
        </span>
        <span className="sr-only">{spokenValue}</span>
      </span>
    </div>
  );
}
