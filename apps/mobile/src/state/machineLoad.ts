import { createMachineLoads } from "@t3tools/client-runtime/state/machine-load";

import { environmentPresentations } from "./presentation";
import { environmentServerConfigsAtom, serverEnvironment } from "./server";

export const machineLoads = createMachineLoads({
  presentationsAtom: environmentPresentations.presentationsAtom,
  serverConfigsAtom: environmentServerConfigsAtom,
  liveHostResources: serverEnvironment.liveHostResources,
});
