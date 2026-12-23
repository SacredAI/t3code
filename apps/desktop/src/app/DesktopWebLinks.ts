// oxlint-disable effecttsgo/node-builtin-import -- Turns the file path an OS hands over into a link.
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import { promptLinkAppPath } from "@t3tools/shared/promptLinks";

import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { WEB_LINK_OPEN_CHANNEL } from "../ipc/channels.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";

export const isWebLink = (value: string) => {
  if (!URL.canParse(value)) return false;
  const { protocol } = new URL(value);
  return protocol === "http:" || protocol === "https:";
};

export const isWebPageFile = (path: string) => /\.x?html?$/i.test(path);

/** The web link or local page that a launch argument asks to open. Windows passes both this way. */
export const linkInArgument = (value: string): string | undefined => {
  if (isWebLink(value)) return value;
  return NodePath.isAbsolute(value) && isWebPageFile(value)
    ? NodeURL.pathToFileURL(value).href
    : undefined;
};

/** Teams and Outlook send a link through these Microsoft pages, which check it before it opens. */
const isSafeLinksPage = ({ hostname, pathname }: URL) =>
  hostname.endsWith(".safelinks.protection.outlook.com") ||
  // Teams serves its page from several Microsoft CDN hosts.
  ((hostname === "statics.teams.cdn.office.net" || hostname.endsWith(".static.microsoft")) &&
    pathname.startsWith("/evergreen-assets/safelinks/"));

/** The pull request link that `url` is, or that it carries through a Microsoft link check. */
const pullRequestLinkIn = (url: string): string | undefined => {
  if (sourceControlClients.parseChangeRequestUrl(url) !== null) return url;
  if (!isWebLink(url)) return undefined;
  const page = new URL(url);
  if (!isSafeLinksPage(page)) return undefined;
  // Microsoft does not document which parameter of the Teams page holds the link.
  for (const value of page.searchParams.values()) {
    const link = pullRequestLinkIn(value);
    if (link !== undefined) return link;
  }
  return undefined;
};

export class DesktopWebLinks extends Context.Service<
  DesktopWebLinks,
  {
    /** Whether the link went to the chosen browser, which leaves the app nothing to show. */
    readonly receive: (url: string) => Effect.Effect<boolean>;
    readonly setRendererReady: (ready: boolean) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/app/DesktopWebLinks") {}

const make = Effect.gen(function* () {
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const shell = yield* ElectronShell.ElectronShell;
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  // `browserUrl` goes to the chosen browser if no connected project has the pull request at `url`.
  const pending: Array<{ readonly url: string; readonly browserUrl?: string }> = [];
  let listening: Electron.WebContents | null = null;
  let detachListening: (() => void) | null = null;
  let rendererHasListened = false;

  const stopListening = () => {
    detachListening?.();
    detachListening = null;
    listening = null;
  };

  const flush = Effect.gen(function* () {
    if (listening === null || pending.length === 0) return;
    const window = yield* electronWindow.currentMainOrFirst;
    if (Option.isNone(window) || window.value.webContents !== listening) return;
    if (listening.isDestroyed()) {
      stopListening();
      return;
    }
    const links = pending.splice(0);
    for (const { url, browserUrl } of links) listening.send(WEB_LINK_OPEN_CHANNEL, url, browserUrl);
    // The renderer reveals the window itself for a pull request it can open.
    if (links.every(({ browserUrl }) => browserUrl !== undefined)) return;
    yield* desktopWindow.activate.pipe(Effect.ignore);
  });

  const startListening = Effect.gen(function* () {
    const window = yield* electronWindow.currentMainOrFirst;
    if (Option.isNone(window) || window.value.webContents.isDestroyed()) return;
    const webContents = window.value.webContents;
    if (listening === webContents) return;
    stopListening();
    listening = webContents;
    rendererHasListened = true;
    const onNavigation = (
      event: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>,
    ) => {
      if (event.isMainFrame && !event.isSameDocument) stopListening();
    };
    webContents.on("did-start-navigation", onNavigation);
    webContents.on("render-process-gone", stopListening);
    webContents.once("destroyed", stopListening);
    detachListening = () => {
      webContents.removeListener("did-start-navigation", onNavigation);
      webContents.removeListener("render-process-gone", stopListening);
      webContents.removeListener("destroyed", stopListening);
    };
  });

  return DesktopWebLinks.of({
    receive: Effect.fn("DesktopWebLinks.receive")(function* (url) {
      const settings = Option.getOrUndefined(
        yield* clientSettings.get.pipe(Effect.orElseSucceed(Option.none)),
      );
      if (settings?.externalLinkBrowser && isWebLink(url) && promptLinkAppPath(url) === null) {
        const pullRequestUrl = settings.pullRequestLinksOpenInApp
          ? pullRequestLinkIn(url)
          : undefined;
        if (pullRequestUrl === undefined) {
          yield* desktopWindow.stayHidden;
          return yield* shell.openExternal(url);
        }
        pending.push({ url: pullRequestUrl, browserUrl: url });
      } else {
        pending.push({ url });
      }
      yield* flush;
      if (!rendererHasListened || Option.isSome(yield* electronWindow.main)) return false;
      // macOS fires `activate` only on reopen, not when a link opens the app.
      yield* desktopWindow.activate.pipe(Effect.ignore);
      return false;
    }),
    setRendererReady: Effect.fn("DesktopWebLinks.setRendererReady")(function (ready) {
      return ready ? startListening : Effect.sync(stopListening);
    }, Effect.andThen(flush)),
  });
});

export const layer = Layer.effect(DesktopWebLinks, make);
