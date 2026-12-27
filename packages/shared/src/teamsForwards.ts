import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ServerProvider, ServerProviderModel } from "@t3tools/contracts/server";
import { isProviderRunnable, type ModelListSource } from "./listedModels.ts";
import { REASONING_EFFORT_OPTION_IDS, selectableProviderOptionChoices } from "./model.ts";

export function canRunForwards(
  source: Omit<ModelListSource, "providers">,
  projectId: ProjectId | null,
  provider: ServerProvider,
) {
  return (
    provider.status !== "error" &&
    isProviderRunnable(source, projectId, provider) &&
    (provider.supportedRuntimeModes?.includes("approval-required") ?? true)
  );
}

export function forwardEffortDescriptor(model: ServerProviderModel) {
  const descriptors = model.capabilities?.optionDescriptors ?? [];
  const selects = descriptors.filter((option) => option.type === "select");
  const effort =
    selects.find((option) => option.role === "reasoning") ??
    selects.find(
      (option) => option.role !== "mode" && REASONING_EFFORT_OPTION_IDS.includes(option.id),
    );
  if (!effort || effort.id === "agent") return undefined;
  const options = selectableProviderOptionChoices(effort);
  return options.length ? { ...effort, options } : undefined;
}
