import { assert, describe, it } from "@effect/vitest";
import * as NodeEvents from "node:events";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";

import * as ElectronShell from "../electron/ElectronShell.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { WEB_LINK_OPEN_CHANNEL } from "../ipc/channels.ts";
import * as DesktopWebLinks from "./DesktopWebLinks.ts";

const makeWindow = (settings: Partial<ClientSettings> = {}) => {
  const sent: Array<string> = [];
  /** Links sent with the URL to open in the chosen browser instead. */
  const offered: Array<readonly [url: string, browserUrl: string]> = [];
  const openedOutside: Array<string> = [];
  const revealed: Array<unknown> = [];
  const open = () => {
    const webContents = Object.assign(new NodeEvents.EventEmitter(), {
      isDestroyed: () => false,
      send: (channel: string, url: string, browserUrl?: string) => {
        if (channel !== WEB_LINK_OPEN_CHANNEL) return;
        if (browserUrl === undefined) sent.push(url);
        else offered.push([url, browserUrl]);
      },
    });
    return { webContents } as unknown as Electron.BrowserWindow;
  };
  let window = Option.some(open());
  const reload = () => {
    if (Option.isSome(window)) {
      window.value.webContents.emit("did-start-navigation", {
        isMainFrame: true,
        isSameDocument: false,
      });
    }
  };
  const close = () => {
    const closed = window;
    window = Option.none();
    if (Option.isSome(closed)) closed.value.webContents.emit("destroyed");
  };
  const reopen = () => {
    window = Option.some(open());
  };
  const layer = DesktopWebLinks.layer.pipe(
    Layer.provide(
      DesktopClientSettings.layerTest(Option.some({ ...DEFAULT_CLIENT_SETTINGS, ...settings })),
    ),
    Layer.provide(
      Layer.succeed(ElectronShell.ElectronShell, {
        openExternal: (url) =>
          Effect.sync(() => {
            openedOutside.push(String(url));
            return true;
          }),
        openSystemSettings: () => Effect.succeed(false),
        copyText: () => Effect.void,
        showItemInFolder: () => Effect.void,
      }),
    ),
    Layer.provide(
      Layer.succeed(DesktopWindow.DesktopWindow, {
        activate: Effect.sync(() => void revealed.push(window)),
        stayHidden: Effect.void,
      } as unknown as DesktopWindow.DesktopWindow["Service"]),
    ),
    Layer.provide(
      Layer.succeed(
        ElectronWindow.ElectronWindow,
        ElectronWindow.ElectronWindow.of({
          main: Effect.sync(() => window),
          currentMainOrFirst: Effect.sync(() => window),
          reveal: (target: Electron.BrowserWindow) => Effect.sync(() => void revealed.push(target)),
        } as unknown as ElectronWindow.ElectronWindow["Service"]),
      ),
    ),
  );
  return { sent, offered, openedOutside, revealed, layer, reload, close, reopen };
};

const externalLinkBrowser = { bundleId: "net.imput.helium", name: "Helium" };
const pullRequest = "https://github.com/Effect-TS/effect/pull/9339";
const inTeamsPage = (
  link: string,
  { host = "teams.public.onecdn.static.microsoft", parameter = "url" } = {},
) =>
  `https://${host}/evergreen-assets/safelinks/2/atp-safelinks.html?${parameter}=${encodeURIComponent(link)}` +
  `&locale=en-us&dest=${encodeURIComponent("https://teams.microsoft.com/api/mt/part/au/beta/atpsafelinks/geturlreputationsitev2/")}` +
  `&pc=abc&wau=${encodeURIComponent("https://aus01.safelinks.protection.outlook.com/GetUrlReputation")}` +
  "&si=1&sd=1&ce=prod&cv=1&ssid=1&ring=general&clickparams=abc&bg=%23fff&fg=%23000&fg2=%23000";
const inSafeLink = (link: string, host = "aus01.safelinks.protection.outlook.com") =>
  `https://${host}/?url=${encodeURIComponent(link)}&data=05%7C02&reserved=0`;

describe("DesktopWebLinks", () => {
  it.effect(
    "with a browser chosen, offers only pull requests to the app and never raises it",
    () => {
      const { sent, offered, openedOutside, revealed, layer } = makeWindow({ externalLinkBrowser });
      const offeredLinks = [
        pullRequest,
        inTeamsPage(pullRequest),
        inTeamsPage(pullRequest, { host: "statics.teams.cdn.office.net" }),
        inTeamsPage(pullRequest, { parameter: "undocumented" }),
        inSafeLink(pullRequest),
        inTeamsPage(inSafeLink(pullRequest)),
      ];
      const outsideLinks = [
        "https://example.com/docs",
        "https://github.com/Effect-TS/effect/issues/1",
        inTeamsPage("https://example.com/docs"),
        inTeamsPage(pullRequest, { host: "evilstatic.microsoft" }),
        inTeamsPage(pullRequest, { host: "onecdn.static.microsoft.example.com" }),
        inSafeLink("https://example.com/docs"),
        inSafeLink(pullRequest, "safelinks.protection.outlook.com.example.com"),
        inSafeLink(pullRequest, "evilsafelinks.protection.outlook.com"),
        `https://example.com/?url=${encodeURIComponent(pullRequest)}`,
      ];
      return Effect.gen(function* () {
        const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
        // Nothing listens yet, so a link that cannot be a pull request must not wait for the renderer.
        for (const url of [...offeredLinks, ...outsideLinks]) yield* webLinks.receive(url);
        assert.deepStrictEqual(openedOutside, outsideLinks);

        yield* webLinks.setRendererReady(true);
        assert.deepStrictEqual(
          offered,
          offeredLinks.map((url) => [pullRequest, url]),
        );
        assert.deepStrictEqual(sent, []);
        assert.strictEqual(revealed.length, 0);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("with a browser chosen, still opens T3 Code links and HTML files in the app", () => {
    const { sent, openedOutside, revealed, layer } = makeWindow({ externalLinkBrowser });
    const ownLinks = [
      "https://app.t3.codes/new?prompt=hi",
      "t3code://pair?pairingUrl=https%3A%2F%2Fvps.example.com%2Fpair%23token%3DABC",
      "file:///Users/me/page.html",
    ];
    return Effect.gen(function* () {
      const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
      yield* webLinks.setRendererReady(true);
      for (const url of ownLinks) yield* webLinks.receive(url);
      assert.deepStrictEqual(sent, ownLinks);
      assert.deepStrictEqual(openedOutside, []);
      assert.strictEqual(revealed.length, ownLinks.length);
    }).pipe(Effect.provide(layer));
  });

  it.effect("sends pull requests to the chosen browser when they do not open in the app", () => {
    const { offered, openedOutside, layer } = makeWindow({
      externalLinkBrowser,
      pullRequestLinksOpenInApp: false,
    });
    return Effect.gen(function* () {
      const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
      yield* webLinks.setRendererReady(true);
      yield* webLinks.receive(inTeamsPage(pullRequest));
      assert.deepStrictEqual(openedOutside, [inTeamsPage(pullRequest)]);
      assert.deepStrictEqual(offered, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("holds links until the renderer listens, then delivers them in order", () => {
    const { sent, revealed, layer } = makeWindow();
    return Effect.gen(function* () {
      const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
      yield* webLinks.receive("https://example.com/first");
      yield* webLinks.receive("https://example.com/second");
      assert.deepStrictEqual(sent, []);

      yield* webLinks.setRendererReady(true);
      assert.deepStrictEqual(sent, ["https://example.com/first", "https://example.com/second"]);
      assert.strictEqual(revealed.length, 1);

      yield* webLinks.receive("https://example.com/third");
      assert.deepStrictEqual(sent.at(-1), "https://example.com/third");

      yield* webLinks.setRendererReady(false);
      yield* webLinks.receive("https://example.com/fourth");
      assert.strictEqual(sent.length, 3);
      assert.strictEqual(revealed.length, 2);
    }).pipe(Effect.provide(layer));
  });

  it.effect("asks for a window when a link arrives after the main window closed", () => {
    const { sent, revealed, layer, close, reopen } = makeWindow();
    return Effect.gen(function* () {
      const webLinks = yield* DesktopWebLinks.DesktopWebLinks;
      close();
      yield* webLinks.receive("https://example.com/at-launch");
      assert.strictEqual(revealed.length, 0);

      reopen();
      yield* webLinks.setRendererReady(true);
      assert.deepStrictEqual(sent, ["https://example.com/at-launch"]);
      assert.strictEqual(revealed.length, 1);

      close();
      yield* webLinks.receive("https://example.com/after-close");
      assert.deepStrictEqual(sent, ["https://example.com/at-launch"]);
      assert.strictEqual(revealed.length, 2);

      reopen();
      yield* webLinks.setRendererReady(true);
      assert.deepStrictEqual(sent, [
        "https://example.com/at-launch",
        "https://example.com/after-close",
      ]);
    }).pipe(Effect.provide(layer));
  });
});
