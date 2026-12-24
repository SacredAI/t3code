import { createTeamsEnvironmentAtoms } from "@t3tools/client-runtime/state/teams";

import { connectionAtomRuntime } from "../connection/runtime.ts";

export const teamsEnvironment = createTeamsEnvironmentAtoms(connectionAtomRuntime);
