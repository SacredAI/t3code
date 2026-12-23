import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { MachineLoad } from "@t3tools/client-runtime/state/machine-load";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  createNewTaskDraft,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";

/** Opens a No project draft on the strained machine, with the prompt ready to send. */
export function useStartMachineFix() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const openScratch = useAtomCommand(projectEnvironment.openScratch, { reportFailure: false });

  const fail = (message: string) => Dialog.alert(gt`Could not start without a project`, message);

  return async (
    { environmentId, label }: Pick<MachineLoad, "environmentId" | "label">,
    prompt: string,
  ) => {
    const scratch = await openScratch({ environmentId, input: {} });
    if (scratch._tag === "Failure") {
      if (isAtomCommandInterrupted(scratch)) return;
      fail(
        thrownErrorMessage(squashAtomCommandFailure(scratch), m) ??
          gt`The folder for threads without a project could not be created.`,
      );
      return;
    }
    try {
      await waitForComposerDraftsLoaded();
    } catch {
      fail(gt`Drafts could not be loaded.`);
      return;
    }
    // The user went elsewhere while this waited; opening the draft would pull them away.
    if (!navigation.isFocused()) return;
    const project = { environmentId, projectId: scratch.value.id };
    const draftId = createNewTaskDraft(project);
    setComposerDraftText(draftId, prompt);
    selectDetail({
      name: "Thread",
      params: { draft: { ...project, title: label, draftId } },
    });
  };
}
