import { isWindowsRenameLock } from "@t3tools/shared/atomicWrite";
import { cliArchiveTarCommand } from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import { HttpClient } from "effect/http";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as ProcessRunner from "../processRunner.ts";

const VERSION = "0.8.0";
const DOWNLOAD_URL = `https://github.com/ivankovic/omnidiff/releases/download/v${VERSION}`;

const WINDOWS_ASSET = {
  name: "omnidiff-x86_64-pc-windows-msvc.zip",
  sha256: "ec03eedc361cc3149e49d76f77180e0a405f4ddb91c50c73dbe5b1fbaf672cec",
};
// The musl builds are static, so they run on any distribution.
const ASSETS: Readonly<Partial<Record<string, typeof WINDOWS_ASSET>>> = {
  "darwin-arm64": {
    name: "omnidiff-aarch64-apple-darwin.tar.gz",
    sha256: "610aeb5ecb179fd74f39254ae370bfe68a2e204bd2273e965590f2acac0c0555",
  },
  "darwin-x64": {
    name: "omnidiff-x86_64-apple-darwin.tar.gz",
    sha256: "f88a89c83bd376f3aa1f990cd4666cd6d84450c6661cc72d9eaacf7fa82a848f",
  },
  "linux-arm64": {
    name: "omnidiff-aarch64-unknown-linux-musl.tar.gz",
    sha256: "3b9ec29cd31a3f042be4039e6625ba99d3cac8c46a496d2241af1120555004c5",
  },
  "linux-x64": {
    name: "omnidiff-x86_64-unknown-linux-musl.tar.gz",
    sha256: "02f5324ddb146b1ac9500df268095765b6a69b293a2e053920725705ccbf8843",
  },
  "win32-x64": WINDOWS_ASSET,
  // omnidiff has no Windows ARM64 build; Windows 11 on ARM runs x64 under emulation.
  "win32-arm64": WINDOWS_ASSET,
};

export class OmnidiffInstallError extends Schema.TaggedError<OmnidiffInstallError>()(
  "OmnidiffInstallError",
  { step: Schema.String, cause: Schema.Defect() },
) {
  override get message(): string {
    const reason = this.cause instanceof Error ? `: ${this.cause.message}` : ".";
    return `Could not ${this.step} omnidiff ${VERSION}${reason}`;
  }
}

const failTo = (step: string) =>
  Effect.mapError((cause: unknown) => new OmnidiffInstallError({ step, cause }));

/** The pinned omnidiff's executable, downloaded when absent, or null when it has no build for this host. */
export const ensureOmnidiff = Effect.fn("omnidiff.ensure")(function* (baseDir: string) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const runner = yield* ProcessRunner.ProcessRunner;
  const httpClient = yield* HttpClient.HttpClient;
  const platform = yield* HostProcess.Platform;
  const asset = ASSETS[`${platform}-${yield* HostProcess.Architecture}`];
  if (asset === undefined) return null;

  const executable = platform === "win32" ? "omnidiff.exe" : "omnidiff";
  const parent = path.join(baseDir, "tools", "omnidiff");
  const target = path.join(parent, VERSION);
  const installed = path.join(target, executable);
  const isInstalled = fileSystem.exists(installed).pipe(failTo("find"));
  if (yield* isInstalled) return installed;

  const archive = yield* HttpClient.filterStatusOk(httpClient)
    .get(`${DOWNLOAD_URL}/${asset.name}`)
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
          new OmnidiffInstallError({
            step,
            cause: new Error(`exit code ${String(code)}: ${stderr.trim()}`),
          }),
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
  const unpacked = path.join(staging, VERSION);
  yield* fileSystem
    .writeFile(archivePath, archive)
    .pipe(Effect.andThen(fileSystem.makeDirectory(unpacked)), failTo("unpack"));
  yield* run("unpack", tar, ["-xf", archivePath, "-C", unpacked]);
  yield* run("run", path.join(unpacked, executable), ["--version"]);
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
  yield* Effect.logInfo("Installed omnidiff", { executable: installed });
  return installed;
}, Effect.scoped);
