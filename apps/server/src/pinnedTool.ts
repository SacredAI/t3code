import { isWindowsRenameLock } from "@t3tools/shared/atomicWrite";
import { cliArchiveTarCommand } from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "./processRunner.ts";

/** A release build for one host. */
interface PinnedToolAsset {
  readonly name: string;
  readonly sha256: string;
  /** Where the archive keeps the executable. */
  readonly executable: string;
}

/** A program this server downloads itself, so every host has the version its code was written for. */
export interface PinnedTool {
  readonly name: string;
  readonly version: string;
  readonly downloadUrl: string;
  /** Keyed by `platform-architecture`; hosts without a build are absent. */
  readonly assets: Readonly<Partial<Record<string, PinnedToolAsset>>>;
}

export class PinnedToolInstallError extends Schema.TaggedError<PinnedToolInstallError>()(
  "PinnedToolInstallError",
  { tool: Schema.String, version: Schema.String, step: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    const reason = this.cause instanceof Error ? `: ${this.cause.message}` : ".";
    return `Could not ${this.step} ${this.tool} ${this.version}${reason}`;
  }
}

/** The tool's executable, downloaded when absent, or null when it has no build for this host. */
export const ensurePinnedTool = Effect.fn("pinnedTool.ensure")(function* (
  tool: PinnedTool,
  baseDir: string,
) {
  const installError = (step: string, cause: unknown) =>
    new PinnedToolInstallError({ tool: tool.name, version: tool.version, step, cause });
  const failTo = (step: string) => Effect.mapError((cause: unknown) => installError(step, cause));
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const runner = yield* ProcessRunner.ProcessRunner;
  const httpClient = yield* HttpClient.HttpClient;
  const platform = yield* HostProcess.Platform;
  const asset = tool.assets[`${platform}-${yield* HostProcess.Architecture}`];
  if (asset === undefined) return null;

  const parent = path.join(baseDir, "tools", tool.name);
  const target = path.join(parent, tool.version);
  const installed = path.join(target, asset.executable);
  const isInstalled = fileSystem.exists(installed).pipe(failTo("find"));
  if (yield* isInstalled) return installed;

  const archive = yield* HttpClient.filterStatusOk(httpClient)
    .get(`${tool.downloadUrl}/${asset.name}`)
    .pipe(
      Effect.flatMap((response) => response.arrayBuffer),
      Effect.map((buffer) => new Uint8Array(buffer)),
      Effect.timeout(Duration.minutes(10)),
      failTo("download"),
    );
  yield* digest.digest(Digest.sha256, archive).pipe(
    Effect.map(Hex.encode),
    Effect.filterOrFail(
      (actual) => actual === asset.sha256,
      (actual) => new Error(`expected SHA-256 ${asset.sha256}, got ${actual}`),
    ),
    failTo("verify"),
  );

  const run = (step: string, command: string, args: ReadonlyArray<string>) =>
    // Antivirus scans can hold the first launch of a downloaded binary for half a minute.
    runner.run({ command, args, timeout: Duration.minutes(2) }).pipe(
      failTo(step),
      Effect.filterOrFail(
        ({ code }) => code === 0,
        ({ code, stderr }) =>
          installError(step, new Error(`exit code ${String(code)}: ${stderr.trim()}`)),
      ),
    );
  const tar = cliArchiveTarCommand(platform, yield* HostProcess.Environment);
  const staging = yield* Effect.acquireRelease(
    fileSystem
      .makeDirectory(parent, { recursive: true })
      .pipe(
        Effect.andThen(fileSystem.makeTempDirectory({ directory: parent, prefix: ".staging-" })),
      ),
    // Windows can still hold the binary; a leftover must not replace the install's own result.
    (directory) =>
      fileSystem.remove(directory, { recursive: true }).pipe(Effect.ignore({ log: true })),
  ).pipe(failTo("unpack"));
  const archivePath = path.join(staging, asset.name);
  const unpacked = path.join(staging, tool.version);
  yield* fileSystem
    .writeFile(archivePath, archive)
    .pipe(Effect.andThen(fileSystem.makeDirectory(unpacked)), failTo("unpack"));
  yield* run("unpack", tar, ["-xf", archivePath, "-C", unpacked]);
  yield* run("run", path.join(unpacked, asset.executable), ["--version"]);
  yield* fileSystem.rename(unpacked, target).pipe(
    // Windows locks a binary for a moment after it ran.
    Effect.retry({
      times: 40,
      schedule: Schedule.spaced("250 millis"),
      while: (error) => platform === "win32" && isWindowsRenameLock(error),
    }),
    failTo("install"),
    // Another server sharing this directory can have installed it first.
    Effect.catch((error) =>
      isInstalled.pipe(
        Effect.filterOrFail(
          (exists) => exists,
          () => error,
        ),
      ),
    ),
  );
  yield* Effect.logInfo(`Installed ${tool.name}`, { executable: installed });
  return installed;
}, Effect.scoped);
