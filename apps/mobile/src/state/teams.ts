import { createTeamsEnvironmentAtoms } from "@t3tools/client-runtime/state/teams";

import { connectionAtomRuntime } from "../connection/runtime";

export const teamsEnvironment = createTeamsEnvironmentAtoms(connectionAtomRuntime);
