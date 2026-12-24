import { WS_METHODS } from "@t3tools/contracts/rpc";
import type * as Atom from "effect/reactivity/Atom";

import type { EnvironmentRegistry } from "../connection/registry.ts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";

export function createTypstEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    /** A document's pages, live for as long as the atom is mounted. */
    preview: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:typst:preview",
      tag: WS_METHODS.typstPreview,
      // Each open document holds a renderer process on the server.
      idleTtlMs: 30_000,
    }),
    /** The source behind a passage of those pages. */
    locate: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:typst:locate",
      tag: WS_METHODS.typstLocate,
    }),
  };
}
