// oxlint-disable effecttsgo/node-builtin-import -- This platform boundary asks macOS for its browsers and opens links in them.
import * as NodeChildProcess from "node:child_process";
import { InstalledBrowser } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import browsersScript from "./browsers.jxa.js?raw";
import { JXA_STDIN_ARGS, sendJxaScript } from "./MacJxa.ts";

const LIST_TIMEOUT_MS = 5_000;

// Every channel and development build starts with this id, and one of them would send links back here.
const T3_CODE_BUNDLE_ID = "com.t3tools.t3code";

export class MacBrowserError extends Schema.TaggedError<MacBrowserError>()("MacBrowserError", {
  operation: Schema.String,
  cause: Schema.Defect(),
}) {
  override get message(): string {
    return `macOS could not ${this.operation}.`;
  }
}

const decodeBrowsers = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(InstalledBrowser)),
);

/** What macOS offers as a default web browser, by name. Several copies of an app count as one. */
export function readMacBrowsers(output: string): ReadonlyArray<InstalledBrowser> {
  const browsers = new Map(
    decodeBrowsers(output)
      .filter(({ bundleId }) => bundleId !== "" && !bundleId.startsWith(T3_CODE_BUNDLE_ID))
      .map((browser) => [browser.bundleId, browser]),
  );
  return [...browsers.values()].sort((left, right) => left.name.localeCompare(right.name));
}

export const listMacBrowsers = Effect.tryPromise({
  try: () =>
    new Promise<string>((resolve, reject) => {
      const child = NodeChildProcess.execFile(
        "/usr/bin/osascript",
        JXA_STDIN_ARGS,
        { timeout: LIST_TIMEOUT_MS },
        (error, stdout) => (error ? reject(error) : resolve(stdout)),
      );
      sendJxaScript(child.stdin, browsersScript);
    }).then(readMacBrowsers),
  catch: (cause) => new MacBrowserError({ operation: "list browsers", cause }),
});

/** Opens the link in front. Fails when macOS finds no app with this id or cannot open it. */
export const openInMacBrowser = (bundleId: string, url: string) =>
  Effect.tryPromise({
    try: () =>
      new Promise<void>((resolve, reject) => {
        NodeChildProcess.execFile("/usr/bin/open", ["-b", bundleId, url], (error) =>
          error ? reject(error) : resolve(),
        );
      }),
    catch: (cause) => new MacBrowserError({ operation: `open a link in ${bundleId}`, cause }),
  });
