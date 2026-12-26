import { InstalledBrowser } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopWebLinks from "../../app/DesktopWebLinks.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

import { listMacBrowsers } from "../../electron/MacBrowsers.ts";
import { listWindowsBrowsers } from "../../electron/WindowsBrowsers.ts";

export const setReady = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.WEB_LINK_READY_CHANNEL,
  payload: Schema.Boolean,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.webLinks.setReady")(function* (ready) {
    const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
    yield* webLinks.setRendererReady(ready);
  }),
});

export const listBrowsers = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.WEB_LINK_BROWSERS_CHANNEL,
  payload: Schema.Void,
  result: Schema.Array(InstalledBrowser),
  handler: Effect.fn("desktop.ipc.webLinks.listBrowsers")(function* () {
    return yield* (yield* HostProcess.Platform) === "win32" ? listWindowsBrowsers : listMacBrowsers;
  }),
});
