import { assert, describe, it } from "@effect/vitest";
import { DEFAULT_CLIENT_SETTINGS, type ClientSettings } from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { WindowsRegistry } from "@t3tools/shared/managedPolicyFile";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as NodeEvents from "node:events";
import { beforeEach, vi } from "vite-plus/test";

const { execFileMock, openExternalMock, showMessageBox, spawnMock, writeTextMock } = vi.hoisted(
  () => ({
    execFileMock: vi.fn(),
    spawnMock: vi.fn(),
    openExternalMock: vi.fn(),
    showMessageBox: vi.fn(),
    writeTextMock: vi.fn(),
  }),
);

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile: execFileMock,
  spawn: spawnMock,
}));
vi.mock("electron", () => ({
  app: { whenReady: async () => undefined },
  BrowserWindow: { getFocusedWindow: () => null },
  shell: {
    openExternal: openExternalMock,
  },
  clipboard: {
    writeText: writeTextMock,
  },
}));

import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as ElectronDialog from "./ElectronDialog.ts";
import * as ElectronShell from "./ElectronShell.ts";
import { readMacBrowsers } from "./MacBrowsers.ts";
import { listWindowsBrowsers } from "./WindowsBrowsers.ts";

/** The string values of registry keys, by path. */
type Hive = Readonly<Record<string, Readonly<Record<string, string>>>>;
const layerRegistry = ({ machine = {}, user = {} }: { machine?: Hive; user?: Hive } = {}) => {
  const read = (hive: Hive) => {
    // Registry paths ignore case.
    const keys = new Map(Object.entries(hive).map(([path, key]) => [path.toLowerCase(), key]));
    return (path: string) => {
      const key = keys.get(path.toLowerCase());
      if (key === undefined) return Effect.undefined;
      const values = Object.entries(key).map(([name, data]) => ({
        name,
        type: "REG_SZ" as const,
        data,
      }));
      return Effect.succeed({ values, subkeys: [] });
    };
  };
  return Layer.succeed(WindowsRegistry, {
    readMachineKey: read(machine),
    readUserKey: read(user),
  });
};

const helium = { bundleId: "net.imput.helium", name: "Helium" };

const layerShell = (
  externalLinkBrowser: ClientSettings["externalLinkBrowser"] = null,
  platform: NodeJS.Platform = "darwin",
  registry = layerRegistry(),
) =>
  ElectronShell.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        DesktopClientSettings.layerTest(
          Option.some({ ...DEFAULT_CLIENT_SETTINGS, externalLinkBrowser }),
        ),
        Layer.mock(ElectronDialog.ElectronDialog)({ showMessageBox }),
        Layer.succeed(HostProcess.Platform, platform),
        registry,
      ),
    ),
  );

describe("ElectronShell", () => {
  beforeEach(() => {
    execFileMock.mockReset();
    spawnMock.mockReset();
    showMessageBox.mockReset();
    openExternalMock.mockReset();
    writeTextMock.mockReset();
  });

  it.effect("opens remote SSH editor URLs", () =>
    Effect.gen(function* () {
      openExternalMock.mockResolvedValue(undefined);

      const electronShell = yield* ElectronShell.ElectronShell;
      const result = yield* electronShell.openExternal(
        "vscode://vscode-remote/ssh-remote+user%40example.com/home/user/project",
      );

      assert.equal(result, true);
      assert.deepEqual(openExternalMock.mock.calls, [
        ["vscode://vscode-remote/ssh-remote+user%40example.com/home/user/project"],
      ]);
    }).pipe(Effect.provide(layerShell())),
  );

  it.effect("opens local editor file deep links", () =>
    Effect.gen(function* () {
      openExternalMock.mockResolvedValue(undefined);

      const urls = [
        "cursor://file/Users/me/repo/file.md:186",
        "vscode://file/Users/me/repo/file.md:3:7",
        "vscode-insiders://file/Users/me/repo/file.md",
        "vscodium://file/C:/Users/me/repo/file.md:3",
      ];
      const electronShell = yield* ElectronShell.ElectronShell;
      const results = yield* Effect.forEach(urls, (url) => electronShell.openExternal(url));

      assert.deepEqual(results, [true, true, true, true]);
      assert.deepEqual(
        openExternalMock.mock.calls,
        urls.map((url) => [url]),
      );
    }).pipe(Effect.provide(layerShell())),
  );

  it.effect("does not open editor URLs that are not absolute local file links", () =>
    Effect.gen(function* () {
      openExternalMock.mockResolvedValue(undefined);

      const electronShell = yield* ElectronShell.ElectronShell;
      const results = yield* Effect.forEach(
        [
          "cursor://user@file/Users/me/repo/file.md",
          "cursor://:secret@file/Users/me/repo/file.md",
          "cursor://file:8080/Users/me/repo/file.md",
          "cursor://anysphere.cursor-deeplink/prompt?text=hi",
          "vscode://vscode.git/clone?url=https%3A%2F%2Fexample.com%2Frepo.git",
          "cursor://file",
          "cursor://file/",
          "cursor:file/Users/me/repo/file.md",
          "foo://file/Users/me/repo/file.md",
          "zed://file/Users/me/repo/file.md",
          "jetbrains://file/Users/me/repo/file.md",
          "javascript:alert(1)",
        ],
        (url) => electronShell.openExternal(url),
      );

      assert.deepEqual(results, Array(12).fill(false));
      assert.equal(openExternalMock.mock.calls.length, 0);
    }).pipe(Effect.provide(layerShell())),
  );

  it.effect("does not open editor URLs that mix up link shapes", () =>
    Effect.gen(function* () {
      openExternalMock.mockResolvedValue(undefined);

      const electronShell = yield* ElectronShell.ElectronShell;
      const results = yield* Effect.all([
        electronShell.openExternal("zed://extension/attacker"),
        electronShell.openExternal("vscode://ssh/example.com/home/user/project"),
        electronShell.openExternal("jetbrains://idea/navigate/reference?project=x&path=y"),
        electronShell.openExternal("jetbrains://gateway/ssh/environment?launchIde=true"),
        electronShell.openExternal("jetbrains://gateway/com.example.provider/connect?h=x"),
      ]);

      assert.deepEqual(results, [false, false, false, false, false]);
      assert.equal(openExternalMock.mock.calls.length, 0);
    }).pipe(Effect.provide(layerShell())),
  );

  it.effect("does not open unsafe external URLs", () =>
    Effect.gen(function* () {
      const electronShell = yield* ElectronShell.ElectronShell;
      const result = yield* electronShell.openExternal("file:///etc/passwd");

      assert.equal(result, false);
      assert.equal(openExternalMock.mock.calls.length, 0);
    }).pipe(Effect.provide(layerShell())),
  );

  it.effect("opens web links in the chosen browser, never in the OS default", () =>
    Effect.gen(function* () {
      execFileMock.mockImplementation((_file, _args, done) => done(null));
      openExternalMock.mockResolvedValue(undefined);

      const electronShell = yield* ElectronShell.ElectronShell;
      assert.equal(yield* electronShell.openExternal("https://example.com/a?b=c"), true);
      assert.deepEqual(
        execFileMock.mock.calls.map(([file, args]) => [file, args]),
        [["/usr/bin/open", ["-b", helium.bundleId, "https://example.com/a?b=c"]]],
      );
      assert.equal(openExternalMock.mock.calls.length, 0);

      yield* electronShell.openExternal("cursor://file/Users/me/repo/file.md");
      assert.deepEqual(openExternalMock.mock.calls, [["cursor://file/Users/me/repo/file.md"]]);
    }).pipe(Effect.provide(layerShell(helium))),
  );

  it.effect("reports a link the chosen browser could not open and lets the user copy it", () =>
    Effect.gen(function* () {
      execFileMock.mockImplementation((_file, _args, done) => done(new Error("exit 1")));
      showMessageBox.mockReturnValue(Effect.succeed({ response: 0, checkboxChecked: false }));
      writeTextMock.mockResolvedValue(undefined);

      const electronShell = yield* ElectronShell.ElectronShell;
      assert.equal(yield* electronShell.openExternal("https://example.com/"), false);
      assert.include(showMessageBox.mock.calls[0]?.[0].message, "Helium");
      assert.deepEqual(writeTextMock.mock.calls, [["https://example.com/"]]);
      assert.equal(openExternalMock.mock.calls.length, 0);
    }).pipe(Effect.provide(layerShell(helium))),
  );

  it("never offers a T3 Code build as the browser for its own links", () => {
    const listed = [
      { bundleId: "com.t3tools.t3code", name: "T3 Code (Nightly)" },
      { bundleId: "com.t3tools.t3code.dev.t3code", name: "T3 Code (Dev)" },
      { bundleId: "com.apple.Safari", name: "Safari" },
      helium,
      helium,
    ];
    assert.deepEqual(readMacBrowsers(`${JSON.stringify(listed)}\n`), [helium, listed[2]!]);
  });

  describe("on Windows", () => {
    // As Edge, Chrome, Firefox and Paint register on Windows Server 2025.
    const client = (name: string) => `Software\\Clients\\StartMenuInternet\\${name}\\Capabilities`;
    const openCommand = (handler: string) => `SOFTWARE\\Classes\\${handler}\\shell\\open\\command`;
    const store = "Software\\Classes\\Local Settings\\Packages\\Browser\\App\\Capabilities";
    const paint = "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Applets\\Paint\\Capabilities";
    const registry = layerRegistry({
      machine: {
        "SOFTWARE\\RegisteredApplications": {
          Paint: paint,
          "Internet Explorer": client("IEXPLORE.EXE"),
          "Google Chrome": client("Google Chrome"),
          "Firefox-308046B0AF4A39CB": client("Firefox-308046B0AF4A39CB"),
        },
        [paint]: { ApplicationName: "@mspaint.exe,-57344" },
        [`${client("IEXPLORE.EXE")}\\URLAssociations`]: { https: "IE.HTTPS" },
        [openCommand("IE.HTTPS")]: { "": '"C:\\Internet Explorer\\iexplore.exe" %1' },
        [client("Google Chrome")]: { ApplicationName: "Google Chrome" },
        [`${client("Google Chrome")}\\URLAssociations`]: { https: "ChromeHTML" },
        [openCommand("ChromeHTML")]: {
          "": '"C:\\Program Files\\Google\\chrome.exe" --single-argument %1',
        },
        [client("Firefox-308046B0AF4A39CB")]: { ApplicationName: "Firefox" },
        [`${client("Firefox-308046B0AF4A39CB")}\\URLAssociations`]: { https: "FirefoxURL-1" },
        [openCommand("FirefoxURL-1")]: {
          "": '"C:\\Program Files\\Mozilla Firefox\\firefox.exe" -osint -url "%1"',
        },
      },
      user: {
        "SOFTWARE\\RegisteredApplications": { "T3 Code": client("T3 Code"), AppXstore: store },
        [`${client("T3 Code")}\\URLAssociations`]: { https: "T3CodeWebLink" },
        [openCommand("T3CodeWebLink")]: { "": '"C:\\T3 Code.exe" -- "%1"' },
        [`${store}\\URLAssociations`]: { https: "AppXhandler" },
      },
    });
    const chrome = { bundleId: "Google Chrome", name: "Google Chrome" };
    const firefox = { bundleId: "Firefox-308046B0AF4A39CB", name: "Firefox" };

    it.effect("lists the browsers that can open a link, without T3 Code", () =>
      Effect.gen(function* () {
        assert.deepEqual(yield* listWindowsBrowsers, [firefox, chrome]);
      }).pipe(Effect.provide(registry)),
    );

    it.effect.each([
      [
        chrome,
        "C:\\Program Files\\Google\\chrome.exe",
        "--single-argument https://example.com/a%20b",
      ],
      [
        firefox,
        "C:\\Program Files\\Mozilla Firefox\\firefox.exe",
        '-osint -url "https://example.com/a%20b"',
      ],
    ] as const)("opens links with the command $0.name registered", ([browser, file, parameters]) =>
      Effect.gen(function* () {
        spawnMock.mockImplementation(() => {
          const child = Object.assign(new NodeEvents.EventEmitter(), { unref: () => undefined });
          queueMicrotask(() => child.emit("spawn"));
          return child;
        });
        const electronShell = yield* ElectronShell.ElectronShell;
        assert.isTrue(yield* electronShell.openExternal("https://example.com/a b"));
        assert.deepEqual(
          spawnMock.mock.calls.map(([command, args, options]) => [command, args, options.argv0]),
          [[file, [parameters], `"${file}"`]],
        );
        assert.equal(openExternalMock.mock.calls.length, 0);
      }).pipe(Effect.provide(layerShell(browser, "win32", registry))),
    );

    it.effect("reports a link for a browser that was removed", () =>
      Effect.gen(function* () {
        showMessageBox.mockReturnValue(Effect.succeed({ response: 1, checkboxChecked: false }));
        const electronShell = yield* ElectronShell.ElectronShell;
        assert.isFalse(yield* electronShell.openExternal("https://example.com/"));
        assert.include(showMessageBox.mock.calls[0]?.[0].message, "Helium");
      }).pipe(Effect.provide(layerShell(helium, "win32", registry))),
    );
  });
});
