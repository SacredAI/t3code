import { useAtomValue } from "@effect/atom-react";
import { describeMachineStatus } from "@t3tools/client-runtime/state/machine-load";
import { useGT, useMessages } from "gt-react";

import { environmentHostPressureAtom, environmentPresentations } from "../../state/presentation";
import { toneOf } from "./ThreadDetailsMachineLoad";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
import { UsageRow } from "./ThreadDetailsUsage";

/** Whether each connected machine keeps up with its work. Hidden while there is only one. */
export function ThreadDetailsMachines() {
  const gt = useGT();
  const m = useMessages();
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const pressures = useAtomValue(environmentHostPressureAtom);
  if (presentations.size < 2) return null;
  return (
    <ThreadDetailsSection
      headingId="thread-details-machines-heading"
      title={gt({
        context: "thread details item: every connected machine's status",
      })`All machines`}
      data-thread-details-compact-rows
    >
      <div className="grid grid-cols-[auto_minmax(1.5rem,1fr)_auto] gap-x-3 text-xs">
        {Array.from(presentations, ([environmentId, presentation]) => {
          const name = presentation.entry.target.label;
          const status = describeMachineStatus(presentation, pressures.get(environmentId), m);
          return (
            <UsageRow
              key={environmentId}
              label={name}
              fill={null}
              tone={toneOf(status.level)}
              value={status.label}
              description={status.reason === null ? [] : [status.reason]}
              tooltip={<span className="text-foreground">{status.reason ?? name}</span>}
              opensUsage="machines"
            />
          );
        })}
      </div>
    </ThreadDetailsSection>
  );
}
