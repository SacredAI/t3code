import { createMachineLoads } from "@t3tools/client-runtime/state/machine-load";

import { environmentPresentations } from "./environments.ts";
import { serverEnvironment } from "./server.ts";
import { environmentServerConfigsAtom } from "./threadList.ts";

export const machineLoads = createMachineLoads({
  presentationsAtom: environmentPresentations.presentationsAtom,
  serverConfigsAtom: environmentServerConfigsAtom,
  liveHostResources: serverEnvironment.liveHostResources,
});
