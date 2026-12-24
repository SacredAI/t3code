import { TeamsChatsResult, TeamsError } from "@t3tools/contracts/teams";
import * as Effect from "effect/Effect";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Teams from "./Teams.ts";

const unavailable = (error: { readonly message: string }) =>
  new TeamsError({ reason: "unreachable", detail: error.message, cause: error });

/** Finds chats for a client on the machine this environment's agents send from. */
export const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const teams = yield* Teams.Teams;

  return Effect.fn("sendingChats")(function* (query: string) {
    const { sendFrom } = (yield* settings.getSettings.pipe(Effect.mapError(unavailable))).teams;
    if (sendFrom === null) return { chats: [] };
    if (sendFrom === (yield* environment.getEnvironmentId)) {
      return { chats: yield* teams.knownChats(query) };
    }
    return yield* peers
      .call({
        environmentId: sendFrom,
        tool: "teams_known_chats",
        arguments: { query },
        // The user asks, not an agent, so no agent's modes narrow the link.
        limits: { runtimeMode: "full-access", interactionMode: "default" },
        success: TeamsChatsResult,
      })
      .pipe(Effect.mapError(unavailable));
  });
});
