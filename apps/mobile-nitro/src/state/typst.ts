import { createTypstEnvironmentAtoms } from "@t3tools/client-runtime/state/typst";

import { connectionAtomRuntime } from "../connection/runtime.ts";

export const typstEnvironment = createTypstEnvironmentAtoms(connectionAtomRuntime);
