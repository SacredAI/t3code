import { MAC_PERMISSION_SETTINGS_URLS } from "../permissions/MacPermission.ts";
import {
  isLocalEditorFileUrl,
  REMOTE_CAPABLE_EDITOR_IDS,
  remoteSchemeForEditor,
} from "@t3tools/contracts/editor";
import type { SystemSettingsPane } from "@t3tools/contracts/ipc";
import type { InstalledBrowser } from "@t3tools/contracts/settings";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { WindowsRegistry } from "@t3tools/shared/managedPolicyFile";
import { msg } from "gt-i18n";

import * as Electron from "electron";

import { m } from "../i18n/messages.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as ElectronDialog from "./ElectronDialog.ts";

import { openInMacBrowser } from "./MacBrowsers.ts";
import { openInWindowsBrowser } from "./WindowsBrowsers.ts";

// Remote editor deep links and local editor file links must reach the OS handler.
const SAFE_WEB_PROTOCOLS = new Set(["http:", "https:"]);
const REMOTE_EDITOR_PROTOCOLS = new Set(
  REMOTE_CAPABLE_EDITOR_IDS.flatMap((id) => {
    const scheme = remoteSchemeForEditor(id);
    return scheme === undefined ? [] : [`${scheme}:`];
  }),
);

// "Use T3 Code in another app" opens these apps (apps/web/src/components/mcp/mcpApps.ts). Match
// each exact link shape the wizard sends, never a whole scheme.
const isAppLaunchUrl = (url: URL) =>
  url.protocol === "grokbot:" &&
  url.host === "app" &&
  url.pathname === "/v1/prompt" &&
  url.username.length === 0 &&
  url.password.length === 0 &&
  url.hash.length === 0 &&
  [...url.searchParams.keys()].join() === "text";

// Zed embeds [user@]host in the path; reject passwords and ports there.
const ZED_SSH_PATHNAME = /^\/(?:[^/@:]+@)?[^/@:]+\/.*$/;

const isRemoteEditorUrl = (url: URL) =>
  REMOTE_EDITOR_PROTOCOLS.has(url.protocol) &&
  url.username.length === 0 &&
  url.password.length === 0 &&
  (url.protocol === "zed:"
    ? url.host === "ssh" && ZED_SSH_PATHNAME.test(url.pathname)
    : url.protocol === "jetbrains:"
      ? url.host === "gateway" &&
        url.pathname === "/ssh/environment" &&
        (url.searchParams.get("h") ?? "").length > 0
      : url.host === "vscode-remote" &&
        url.pathname.startsWith("/ssh-remote+") &&
        url.pathname.length > "/ssh-remote+".length);

export function parseSafeExternalUrl(rawUrl: unknown): Option.Option<string> {
  if (typeof rawUrl !== "string") {
    return Option.none();
  }

  try {
    const url = new URL(rawUrl);
    return SAFE_WEB_PROTOCOLS.has(url.protocol) ||
      isAppLaunchUrl(url) ||
      isRemoteEditorUrl(url) ||
      isLocalEditorFileUrl(url)
      ? Option.some(url.href)
      : Option.none();
  } catch {
    return Option.none();
  }
}

/** Links that open in the browser, for callers such as popups that carry no identity. */
export const parseWebExternalUrl = (rawUrl: unknown): Option.Option<string> =>
  Option.filter(parseSafeExternalUrl(rawUrl), (url) =>
    SAFE_WEB_PROTOCOLS.has(new URL(url).protocol),
  );

export class ElectronShell extends Context.Service<
  ElectronShell,
  {
    /** Opens web links in the user's chosen browser, else in the OS default. */
    readonly openExternal: (rawUrl: unknown) => Effect.Effect<boolean>;
    readonly openSystemSettings: (pane: SystemSettingsPane) => Effect.Effect<boolean>;
    readonly copyText: (text: string) => Effect.Effect<void>;
    readonly showItemInFolder: (path: string) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/electron/ElectronShell") {}

/** @public */
export const make = Effect.gen(function* () {
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const dialog = yield* ElectronDialog.ElectronDialog;
  const platform = yield* HostProcess.Platform;
  const registry = yield* WindowsRegistry;

  const copyText = Effect.fn("ElectronShell.copyText")(function (text: string) {
    return Effect.promise(() => Electron.clipboard.writeText(text).catch(() => undefined));
  });

  const openInBrowser = Effect.fn("ElectronShell.openInBrowser")(function* (
    { bundleId, name: browser }: InstalledBrowser,
    url: string,
  ) {
    const opening: Effect.Effect<void, Error> =
      platform === "win32"
        ? openInWindowsBrowser(bundleId, url).pipe(Effect.provideService(WindowsRegistry, registry))
        : openInMacBrowser(bundleId, url);
    const opened = yield* opening.pipe(
      Effect.as(true),
      Effect.catch((error) =>
        Effect.logWarning("Could not open a link in the chosen browser.", error).pipe(
          Effect.as(false),
        ),
      ),
    );
    if (opened) return true;
    // A link can start the app and fail before the app can show a dialog.
    yield* Effect.promise(() => Electron.app.whenReady());
    const { response } = yield* dialog.showMessageBox(
      {
        type: "error",
        message: m(msg`${{ browser }} could not open a link`),
        detail: m(
          msg`If ${{ browser }} is no longer installed, choose another browser in Settings → Browser.`,
        ),
        buttons: [m(msg("Copy link")), m(msg("OK"))],
        defaultId: 0,
        cancelId: 1,
      },
      Electron.BrowserWindow.getFocusedWindow() ?? undefined,
    );
    if (response === 0) yield* copyText(url);
    return false;
  }, Effect.orDie);

  return ElectronShell.of({
    openExternal: Effect.fn("ElectronShell.openExternal")(function* (rawUrl) {
      const externalUrl = Option.getOrUndefined(parseSafeExternalUrl(rawUrl));
      if (externalUrl === undefined) return false;
      if (
        (platform === "darwin" || platform === "win32") &&
        SAFE_WEB_PROTOCOLS.has(new URL(externalUrl).protocol)
      ) {
        // An unreadable settings file is already logged, and the OS default still opens the link.
        const settings = yield* clientSettings.get.pipe(Effect.orElseSucceed(Option.none));
        const browser = Option.getOrUndefined(settings)?.externalLinkBrowser;
        if (browser) return yield* openInBrowser(browser, externalUrl);
      }
      return yield* Effect.promise(() =>
        Electron.shell.openExternal(externalUrl).then(
          () => true,
          () => false,
        ),
      );
    }),
    openSystemSettings: Effect.fn("ElectronShell.openSystemSettings")(function (pane) {
      return Effect.promise(() =>
        Electron.shell.openExternal(MAC_PERMISSION_SETTINGS_URLS[pane]).then(
          () => true,
          () => false,
        ),
      );
    }),
    copyText,
    showItemInFolder: Effect.fn("ElectronShell.showItemInFolder")(function (path) {
      return Effect.sync(() => Electron.shell.showItemInFolder(path));
    }),
  });
});

export const layer = Layer.effect(ElectronShell, make);
