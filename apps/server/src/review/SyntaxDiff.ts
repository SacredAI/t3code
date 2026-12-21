import {
  ReviewSyntaxOverlayError,
  type ReviewSyntaxLabel,
  type ReviewSyntaxOverlay,
  type ReviewSyntaxLine,
  type ReviewSyntaxRange,
} from "@t3tools/contracts";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { resolveCommandPath } from "@t3tools/shared/shell";
import * as Cache from "effect/Cache";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as ProcessRunner from "../processRunner.ts";

// The first release whose JSON output matches OmnidiffOutput.
const MINIMUM_VERSION = "0.8.0";

const OmnidiffHunk = Schema.Struct({
  operation: Schema.Literals(["delete", "insert", "update", "move"]),
  range: Schema.Struct({
    start_row: Schema.Int,
    start_column: Schema.Int,
    end_row: Schema.Int,
    end_column: Schema.Int,
  }),
});
type OmnidiffHunk = typeof OmnidiffHunk.Type;

const OmnidiffSide = Schema.NullOr(
  Schema.Struct({ hunks: Schema.optionalKey(Schema.NullOr(Schema.Array(OmnidiffHunk))) }),
);

const decodeOutput = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      summary: Schema.optionalKey(Schema.NullOr(Schema.String)),
      before: Schema.optionalKey(OmnidiffSide),
      after: Schema.optionalKey(OmnidiffSide),
    }),
  ),
);

const LABELS: Readonly<Record<string, ReviewSyntaxLabel>> = {
  whitespace_only: "whitespace-only",
  comment_only: "comment-only",
  refactor_moved_only: "moved-only",
};

/** Turns omnidiff's byte-column ranges into lines with UTF-16 ranges, dropping whitespace runs. */
export function toSyntaxLines(
  contents: string,
  hunks: ReadonlyArray<OmnidiffHunk> | null | undefined,
): Array<ReviewSyntaxLine> {
  const lines = contents.split("\n");
  const ranges = new Map<number, Array<ReviewSyntaxRange>>();
  for (const { operation, range } of hunks ?? []) {
    for (let row = range.start_row; row <= range.end_row && row < lines.length; row += 1) {
      const bytes = Buffer.from(lines[row] ?? "");
      const from = row === range.start_row ? range.start_column : 0;
      const to = row === range.end_row ? range.end_column : bytes.length;
      const text = bytes.subarray(from, to).toString("utf8");
      const changed = text.trim();
      if (changed === "") continue;
      const rowRanges = ranges.get(row) ?? [];
      ranges.set(row, rowRanges);
      if (operation === "move") continue;
      const start =
        bytes.subarray(0, from).toString("utf8").length + text.length - text.trimStart().length;
      rowRanges.push({ start, end: start + changed.length });
    }
  }
  return [...ranges]
    .sort(([left], [right]) => left - right)
    .map(([row, rowRanges]) => ({
      line: row + 1,
      text: (lines[row] ?? "").replace(/\r$/, ""),
      ranges: rowRanges,
    }))
    .filter((line) => !changesWholeLine(line));
}

/** The row's own background already marks a line changed in full. */
function changesWholeLine({ text, ranges }: ReviewSyntaxLine): boolean {
  if (ranges.length === 0) return false;
  const covered = new Array<boolean>(text.length).fill(false);
  for (const { start, end } of ranges) covered.fill(true, start, end);
  for (let index = 0; index < text.length; index += 1) {
    if (!covered[index] && text[index]?.trim() !== "") return false;
  }
  return true;
}

export interface SyntaxDiffContents {
  readonly oldContents: string;
  readonly newContents: string;
}

/** omnidiff, when the server host has it on PATH: https://github.com/ivankovic/omnidiff */
export class SyntaxDiff extends Context.Service<
  SyntaxDiff,
  {
    /** Reads the contents only when a usable omnidiff is installed. */
    readonly overlay: <E>(input: {
      readonly oldPath: string;
      readonly newPath: string;
      readonly contents: Effect.Effect<SyntaxDiffContents, E>;
    }) => Effect.Effect<ReviewSyntaxOverlay, E | ReviewSyntaxOverlayError>;
  }
>()("t3/review/SyntaxDiff") {}

const make = Effect.gen(function* () {
  const runner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  // Each run parses both files; a large diff must not start one per file at once.
  const permits = yield* Semaphore.make(2);

  // A version per binary, rechecked after an upgrade in place.
  const versions = yield* Cache.make({
    capacity: 4,
    timeToLive: Duration.minutes(1),
    lookup: Effect.fn("SyntaxDiff.version")(function* (binary: string) {
      const output = yield* runner
        .run({ command: binary, args: ["--version"], timeout: Duration.seconds(5) })
        .pipe(
          Effect.mapError(
            (cause) =>
              new ReviewSyntaxOverlayError({
                path: binary,
                detail: "omnidiff --version failed.",
                cause,
              }),
          ),
        );
      return /\d+\.\d+\.\d+/.exec(output.stdout)?.[0] ?? null;
    }),
  });

  const run = Effect.fn("SyntaxDiff.run")(function* (
    binary: string,
    input: { readonly oldPath: string; readonly newPath: string } & SyntaxDiffContents,
  ) {
    const fail = (detail: string, cause?: unknown) =>
      new ReviewSyntaxOverlayError({ path: input.newPath, detail, cause });
    const directory = yield* fileSystem
      .makeTempDirectoryScoped({ prefix: "t3-syntax-diff-" })
      .pipe(Effect.mapError((cause) => fail("Could not create a temporary directory.", cause)));
    // omnidiff reads real files and picks the grammar from the file name.
    const oldFile = path.join(directory, "old", path.basename(input.oldPath));
    const newFile = path.join(directory, "new", path.basename(input.newPath));
    yield* Effect.forEach(
      [
        [oldFile, input.oldContents],
        [newFile, input.newContents],
      ] as const,
      ([file, contents]) =>
        fileSystem.makeDirectory(path.dirname(file), { recursive: true }).pipe(
          Effect.andThen(fileSystem.writeFileString(file, contents)),
          Effect.mapError((cause) => fail("Could not write a temporary file.", cause)),
        ),
    );
    const output = yield* permits
      .withPermits(1)(
        runner.run({
          command: binary,
          args: ["--mode", "json", oldFile, newFile],
          cwd: directory,
          timeout: Duration.seconds(10),
          maxOutputBytes: 16 * 1024 * 1024,
        }),
      )
      .pipe(Effect.mapError((cause) => fail("omnidiff did not finish.", cause)));
    if (output.code !== 0) {
      return yield* fail(
        `omnidiff exited with ${String(output.code)}: ${output.stderr.trim().slice(0, 500)}`,
      );
    }
    const decoded = yield* decodeOutput(output.stdout).pipe(
      Effect.mapError((cause) => fail("omnidiff printed JSON this server cannot read.", cause)),
    );
    return {
      _tag: "ready" as const,
      label: LABELS[decoded.summary ?? ""] ?? null,
      old: toSyntaxLines(input.oldContents, decoded.before?.hunks),
      new: toSyntaxLines(input.newContents, decoded.after?.hunks),
    };
  }, Effect.scoped);

  const overlay: SyntaxDiff["Service"]["overlay"] = Effect.fn("SyntaxDiff.overlay")(
    function* (input) {
      const binary = yield* resolveCommandPath("omnidiff").pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
      );
      if (binary === null) {
        return { _tag: "missing" as const };
      }
      const version = yield* Cache.get(versions, binary);
      if (version === null || compareSemverVersions(version, MINIMUM_VERSION) < 0) {
        return { _tag: "outdated" as const, version };
      }
      const contents = yield* input.contents;
      return yield* run(binary, { oldPath: input.oldPath, newPath: input.newPath, ...contents });
    },
  );

  return SyntaxDiff.of({ overlay });
});

export const layer = Layer.effect(SyntaxDiff, make).pipe(Layer.provide(ProcessRunner.layer));
