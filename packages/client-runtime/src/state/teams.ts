import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import { resendAfterSocketLoss } from "../operations/commands.ts";
import { requestGuarded } from "../rpc/client.ts";
import { createEnvironmentRpcCommand, createEnvironmentRpcQueryAtomFamily } from "./runtime.ts";

export function createTeamsEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  /** Who that environment itself is signed in as, whichever machine it sends from. */
  const status = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:teams:status",
    tag: WS_METHODS.teamsStatus,
  });
  const refreshStatus = (
    { environmentId }: { readonly environmentId: EnvironmentId },
    registry: AtomRegistry.AtomRegistry,
  ) => Effect.sync(() => registry.refresh(status({ environmentId, input: {} })));
  const chats = createEnvironmentRpcQueryAtomFamily(runtime, {
    label: "environment-data:teams:chats",
    tag: WS_METHODS.teamsChats,
  });
  return {
    status,
    chats,
    /**
     * Mounted with a composer, not with its `@` picker: the first read of a user's chats takes
     * seconds, and this has the machine that sends do it before they type a name.
     */
    latestChats: (environmentId: EnvironmentId) => chats({ environmentId, input: { query: "" } }),
    startSignIn: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:teams:sign-in-start",
      tag: WS_METHODS.teamsSignInStart,
    }),
    waitForSignIn: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:teams:sign-in-wait",
      tag: WS_METHODS.teamsSignInWait,
      // Opening Microsoft puts a phone's app in the background, which drops its connection.
      execute: (input) => resendAfterSocketLoss(requestGuarded(WS_METHODS.teamsSignInWait, input)),
      onSuccess: refreshStatus,
    }),
    cancelSignIn: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:teams:sign-in-cancel",
      tag: WS_METHODS.teamsSignInCancel,
    }),
    signOut: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:teams:sign-out",
      tag: WS_METHODS.teamsSignOut,
      onSuccess: refreshStatus,
    }),
    /** Takes up to half a minute: it sends a first message and waits to see it arrive. */
    turnOnAlerts: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:teams:alerts-turn-on",
      tag: WS_METHODS.teamsAlertsTurnOn,
      onSuccess: refreshStatus,
    }),
    setForwards: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:teams:set-forwards",
      tag: WS_METHODS.teamsSetForwards,
      onSuccess: refreshStatus,
    }),
    turnOffAlerts: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:teams:alerts-turn-off",
      tag: WS_METHODS.teamsAlertsTurnOff,
      onSuccess: refreshStatus,
    }),
  };
}
