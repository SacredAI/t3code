import {
  type TypstDocument,
  type TypstLocateInput,
  TypstPreviewError,
  type TypstPreviewState,
  type TypstSource,
} from "@t3tools/contracts/typst";
import * as NodeSocket from "@effect/platform-node/NodeSocket";
import * as Cache from "effect/Cache";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as RcMap from "effect/RcMap";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { issueAssetUrl } from "../assets/AssetAccess.ts";
import * as ServerConfig from "../config.ts";
import { ensurePinnedTool } from "../pinnedTool.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { TINYMIST } from "./tinymistRelease.ts";
import { openTinymist } from "./tinymistSession.ts";

// Covers a reconnect or a switch between files without compiling the document again.
const DOCUMENT_IDLE_TTL = "30 seconds";
// Signed URLs last an hour, and a reader can reload the pages of a document left open for longer.
const PAGES_URL_RENEWAL = "30 minutes";

interface CompiledDocument {
  readonly pages: { readonly revision: string; readonly file: string } | null;
  readonly problems: TypstPreviewState["problems"];
}

/** Renders Typst documents as they change, and finds the source of what a page shows. */
export class TypstPreview extends Context.Service<
  TypstPreview,
  {
    /** The document now, then after each change to it or a file it uses, for as long as it is read. */
    readonly preview: (input: TypstDocument) => Stream.Stream<TypstPreviewState, TypstPreviewError>;
    /** The source of a passage, or null for text no project file holds, such as a page number. */
    readonly locate: (
      input: TypstLocateInput,
    ) => Effect.Effect<TypstSource | null, TypstPreviewError>;
  }
>()("t3/typst/TypstPreview") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const digest = yield* Digest.Digest;
  const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
  const { baseDir } = yield* ServerConfig.ServerConfig;

  const context =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof ensurePinnedTool> | ReturnType<typeof issueAssetUrl>>
    >();
  const executables = yield* Cache.makeWith(
    (directory: string) => ensurePinnedTool(TINYMIST, directory).pipe(Effect.provide(context)),
    {
      capacity: 1,
      timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
    },
  );

  const openDocument = Effect.fn("TypstPreview.openDocument")(function* (input: TypstDocument) {
    const fail = (stage: TypstPreviewError["stage"]) => (cause: unknown) =>
      new TypstPreviewError({ path: input.path, stage, cause });

    const project = yield* workspacePaths
      .normalizeWorkspaceRoot(input.cwd)
      .pipe(Effect.mapError(fail("open")));
    const main = path.resolve(project, input.path);
    const inside = (file: string, root: string) => {
      const relative = path.relative(root, file);
      return !path.isAbsolute(relative) && relative.split(path.sep)[0] !== "..";
    };
    const root = inside(main, project) ? project : path.dirname(main);

    const executable = yield* Cache.get(executables, baseDir).pipe(
      Effect.mapError(fail("install")),
    );
    if (executable === null) {
      return yield* new TypstPreviewError({ path: input.path, stage: "unsupported" });
    }
    const directory = yield* fileSystem
      .makeTempDirectoryScoped({ prefix: "t3-typst-" })
      .pipe(Effect.mapError(fail("start")));
    const tinymist = yield* openTinymist({
      executable,
      root,
      main,
      output: path.join(directory, "pages"),
    }).pipe(Effect.timeout("30 seconds"), Effect.mapError(fail("start")));

    const displayPath = (file: string) =>
      inside(file, project) ? path.relative(project, file).split(path.sep).join("/") : file;

    const documentRef = yield* SubscriptionRef.make<CompiledDocument | null>(null);
    const written: string[] = [];
    const publishPages = Effect.fn("TypstPreview.publishPages")(
      function* () {
        const exported = yield* tinymist.exportPdf;
        if (exported === null) return;
        const revision = yield* fileSystem.readFile(exported).pipe(
          Effect.flatMap((bytes) => digest.digest(Digest.sha256, bytes)),
          Effect.map(Hex.encode),
        );
        const current = yield* SubscriptionRef.get(documentRef);
        if (current?.pages?.revision === revision) {
          if (current.problems.length > 0) {
            yield* SubscriptionRef.set(documentRef, { ...current, problems: [] });
          }
          return;
        }
        // Each revision keeps its own file, so a reader still loading the last one gets it whole.
        const folder = path.join(directory, revision);
        const file = path.join(folder, `${path.basename(main, path.extname(main))}.pdf`);
        yield* fileSystem.makeDirectory(folder, { recursive: true });
        yield* fileSystem.rename(exported, file);
        yield* SubscriptionRef.set(documentRef, { pages: { revision, file }, problems: [] });
        written.push(folder);
        const stale = written.length > 2 ? written.shift() : undefined;
        if (stale !== undefined && !written.includes(stale)) {
          yield* fileSystem.remove(stale, { recursive: true });
        }
      },
      Effect.mapError(fail("export")),
    );

    const publishing = yield* tinymist.nextStatus.pipe(
      Effect.flatMap((status) =>
        status._tag === "compiled"
          ? publishPages()
          : SubscriptionRef.update(documentRef, (current) => ({
              pages: current?.pages ?? null,
              problems: status.problems.map((problem) => ({
                ...problem,
                path: displayPath(problem.path),
              })),
            })),
      ),
      Effect.forever,
      Effect.forkScoped,
    );

    const signPages = Effect.fnUntraced(
      function* (current: CompiledDocument) {
        if (current.pages === null) return { pages: null, problems: current.problems };
        const { revision, file } = current.pages;
        const { relativeUrl } = yield* issueAssetUrl({
          resource: { _tag: "draft-workspace-file", cwd: directory, path: file },
        }).pipe(Effect.provide(context));
        return { pages: { revision, relativeUrl }, problems: current.problems };
      },
      Effect.mapError(fail("export")),
    );

    const locate = Effect.fn("TypstPreview.locateIn")(
      function* (range: Pick<TypstLocateInput, "start" | "end">) {
        const found = [
          yield* tinymist.locate(range.start),
          yield* tinymist.locate(range.end),
        ].filter((point) => point !== null && inside(point.path, root)) as ReadonlyArray<
          NonNullable<Effect.Success<ReturnType<typeof tinymist.locate>>>
        >;
        const [first] = found;
        if (first === undefined) return null;
        // A passage can run on into another file; its quote still covers all of it.
        const lines = found.filter((point) => point.path === first.path).map(({ line }) => line);
        return {
          path: displayPath(first.path),
          startLine: Math.min(...lines),
          endLine: Math.max(...lines),
          contents: yield* fileSystem.readFileString(first.path),
        };
      },
      Effect.mapError(fail("locate")),
    );

    return {
      states: SubscriptionRef.changes(documentRef).pipe(
        Stream.filter((current) => current !== null),
        Stream.switchMap((current) => Stream.tick(PAGES_URL_RENEWAL).pipe(Stream.as(current))),
        Stream.mapEffect(signPages),
      ),
      locate,
      /** Fails when the document can no longer update. */
      ended: Effect.raceFirst(
        Fiber.join(tinymist.ended).pipe(Effect.mapError(fail("start"))),
        Fiber.join(publishing),
      ),
    };
  });

  const documents = yield* RcMap.make({
    lookup: openDocument,
    idleTimeToLive: DOCUMENT_IDLE_TTL,
  });
  // The map would hand a failed or dead process to the next reader too.
  const forgetOnError =
    (key: TypstDocument) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.tapCause(effect, (cause) =>
        Cause.hasInterruptsOnly(cause) ? Effect.void : RcMap.invalidate(documents, key),
      );

  const preview: TypstPreview["Service"]["preview"] = ({ cwd, path }) => {
    const key = { cwd, path };
    return Stream.unwrap(
      RcMap.get(documents, key).pipe(
        forgetOnError(key),
        Effect.map((document) =>
          document.states.pipe(Stream.interruptWhen(document.ended.pipe(forgetOnError(key)))),
        ),
      ),
    );
  };

  const locate: TypstPreview["Service"]["locate"] = Effect.fn("TypstPreview.locate")(function* ({
    cwd,
    path,
    start,
    end,
  }) {
    const key = { cwd, path };
    const document = yield* RcMap.get(documents, key).pipe(forgetOnError(key));
    return yield* document.locate({ start, end });
  }, Effect.scoped);

  return TypstPreview.of({ preview, locate });
});

export const layer = Layer.effect(TypstPreview, make).pipe(
  Layer.provide([ProcessRunner.layer, NodeSocket.layerWebSocketConstructor]),
);
