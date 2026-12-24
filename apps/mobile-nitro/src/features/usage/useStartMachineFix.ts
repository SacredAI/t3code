import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { msg } from "gt-i18n";
import { useNavigation } from "nitro-ui-navigation";

import { useMessages } from "../../i18n/messages.ts";
import { openNewChatWithDraft } from "../../navigation/rootNavigation.ts";
import { setComposerDraftText, waitForComposerDraftsLoaded } from "../../state/composerDrafts.ts";
import { beginNewChat, newChatDraftAtom, selectNewChatProject } from "../../state/newChat.ts";
import { projectEnvironment } from "../../state/projects.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { alert } from "../../ui/uikit.ts";

/** Opens a No project draft on the strained machine, with the prompt ready to send. */
export function useStartMachineFix() {
  const m = useMessages();
  const navigation = useNavigation();
  const fail = (message: string) => alert(m(msg("Could not start without a project")), message);

  return async (environmentId: EnvironmentId, prompt: string) => {
    const scratch = await runAtomCommand(
      appAtomRegistry,
      projectEnvironment.openScratch,
      { environmentId, input: {} },
      { reportFailure: false },
    );
    if (scratch._tag === "Failure") {
      if (isAtomCommandInterrupted(scratch)) return;
      fail(
        thrownErrorMessage(squashAtomCommandFailure(scratch), m) ??
          m(msg("The folder for threads without a project could not be created.")),
      );
      return;
    }
    try {
      await waitForComposerDraftsLoaded();
    } catch {
      fail(m(msg("Drafts could not be loaded.")));
      return;
    }
    // The user went elsewhere while this waited; opening the draft would pull them away.
    if (!navigation.isFocused()) return;
    beginNewChat();
    selectNewChatProject(environmentId, scratch.value.id);
    const draft = appAtomRegistry.get(newChatDraftAtom);
    if (draft !== null) setComposerDraftText(`${environmentId}:${draft.threadId}`, prompt);
    openNewChatWithDraft();
  };
}
