// oxlint-disable effecttsgo/node-builtin-import -- This platform boundary starts the user's browser.
import * as NodeChildProcess from "node:child_process";
import type { InstalledBrowser } from "@t3tools/contracts/settings";
import { type RegistryKey, WindowsRegistry } from "@t3tools/shared/managedPolicyFile";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const REGISTERED_APPLICATIONS = "SOFTWARE\\RegisteredApplications";

// installer.nsh registers T3 Code, which would send links back here. Windows keeps Internet
// Explorer registered although it only opens Edge.
const NOT_OFFERED = new Set(["T3 Code", "Internet Explorer"]);

export class WindowsBrowserError extends Schema.TaggedError<WindowsBrowserError>()(
  "WindowsBrowserError",
  { browser: Schema.String, reason: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return `Windows could not open a link in ${this.browser}: ${this.reason}.`;
  }
}

/** A string value of `key`; "" names its default value. Registry names ignore case. */
const textValue = (key: RegistryKey | undefined, name: string) => {
  const value = key?.values.find((entry) => entry.name.toLowerCase() === name.toLowerCase());
  return value?.type === "REG_SZ" ? value.data : undefined;
};

/** What Windows offers as a default web browser, with the command each registered for links. */
const registeredBrowsers = Effect.gen(function* () {
  const { readMachineKey, readUserKey } = yield* WindowsRegistry;
  const browsers = new Map<string, InstalledBrowser & { readonly command: string }>();
  // Windows prefers what an app registered for this user, so that is read last.
  for (const readKey of [readMachineKey, readUserKey]) {
    const applications = yield* readKey(REGISTERED_APPLICATIONS);
    for (const { name: id } of applications?.values ?? []) {
      const capabilities = textValue(applications, id);
      if (capabilities === undefined || NOT_OFFERED.has(id)) continue;
      const handler = textValue(yield* readKey(`${capabilities}\\URLAssociations`), "https");
      if (handler === undefined) continue;
      const commandKey = `SOFTWARE\\Classes\\${handler}\\shell\\open\\command`;
      const command =
        textValue(yield* readUserKey(commandKey), "") ??
        textValue(yield* readMachineKey(commandKey), "");
      // Apps from the Microsoft Store have no command to run.
      if (command === undefined) continue;
      const name = textValue(yield* readKey(capabilities), "ApplicationName") ?? id;
      browsers.set(id, { bundleId: id, name, command });
    }
  }
  return browsers;
});

export const listWindowsBrowsers = registeredBrowsers.pipe(
  Effect.map((browsers) =>
    [...browsers.values()]
      .map(({ bundleId, name }): InstalledBrowser => ({ bundleId, name }))
      .sort((left, right) => left.name.localeCompare(right.name)),
  ),
);

/** Splits a command such as `"C:\Browser\browser.exe" -url "%1"` and puts the link in it. */
const fillCommand = (command: string, url: string) => {
  const [, quoted, bare, parameters = ""] = /^\s*(?:"([^"]+)"|(\S+))\s*(.*)$/.exec(command) ?? [];
  // A parsed web link holds no spaces, so it stays one argument with or without quotes.
  return {
    file: quoted ?? bare ?? "",
    parameters: parameters.includes("%1") ? parameters.replaceAll("%1", () => url) : url,
  };
};

/** Fails when the browser is no longer registered or does not start. */
export const openInWindowsBrowser = Effect.fn("openInWindowsBrowser")(function* (
  id: string,
  url: string,
) {
  const browser = (yield* registeredBrowsers).get(id);
  if (browser === undefined) {
    return yield* new WindowsBrowserError({ browser: id, reason: "it is not installed" });
  }
  const { file, parameters } = fillCommand(browser.command, url);
  yield* Effect.tryPromise({
    try: () =>
      new Promise<void>((resolve, reject) => {
        const child = NodeChildProcess.spawn(file, [parameters], {
          // Windows ends a child that is not detached when T3 Code quits.
          detached: true,
          stdio: "ignore",
          argv0: `"${file}"`,
          windowsVerbatimArguments: true,
        });
        child.once("error", reject);
        child.once("spawn", () => {
          child.unref();
          resolve();
        });
      }),
    catch: (cause) => new WindowsBrowserError({ browser: id, reason: "it did not start", cause }),
  });
});
