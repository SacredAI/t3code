import { createTeamsEnvironmentAtoms } from "@t3tools/client-runtime/state/teams";
import { tagsTeamsChats } from "@t3tools/client-runtime/teams-settings";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { TeamsChat } from "@t3tools/contracts/teams";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentServerConfig } from "./entities";
import { useDebouncedValue } from "./queries";
import { useEnvironmentQuery } from "./query";
import { useEnvironmentScope } from "./session";

export const teamsEnvironment = createTeamsEnvironmentAtoms(connectionAtomRuntime);

const CHAT_SEARCH_DEBOUNCE_MS = 200;
const NO_CHATS: ReadonlyArray<TeamsChat> = [];

/** The Teams chats matching an `@` query, where the environment's agents can send to them. */
export function useComposerTeamsChats(
  environmentId: EnvironmentId | null,
  query: string,
): ReadonlyArray<TeamsChat> {
  const tagsTeams = tagsTeamsChats(useEnvironmentServerConfig(environmentId));
  const canTagTeams = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const target = tagsTeams && canTagTeams ? environmentId : null;
  const latest = useEnvironmentQuery(target === null ? null : teamsEnvironment.latestChats(target));
  const settledQuery = useDebouncedValue(query.trim().slice(0, 200), CHAT_SEARCH_DEBOUNCE_MS);
  const found = useEnvironmentQuery(
    target !== null && settledQuery !== "" && query !== ""
      ? teamsEnvironment.chats({ environmentId: target, input: { query: settledQuery } })
      : null,
  );
  return found.data?.chats ?? latest.data?.chats ?? NO_CHATS;
}
