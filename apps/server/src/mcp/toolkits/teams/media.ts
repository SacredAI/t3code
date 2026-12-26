import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { TeamsOutgoingMessage, TeamsPicture } from "@t3tools/contracts/teams";
import { imageMimeTypeFromBytes } from "@t3tools/shared/image";
import { teamsMessagePictures } from "@t3tools/shared/teamsMessage";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Digest from "effect/crypto/Digest";
import * as Base64 from "effect/encoding/Base64";
import * as Hex from "effect/encoding/Hex";

import { openMediaFile } from "../../../assets/MediaFile.ts";
import { attachmentRelativePath, threadHtmlRenderAttachmentIds } from "../../../attachmentStore.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as ServerConfig from "../../../config.ts";
import { isWithinRoot } from "../../../workspace/KnownWorkspaces.ts";
import { fencingLinkOrigin } from "../../linkOrigin.ts";
import { loadCaller, unavailable } from "../../threadAccess.ts";

// Graph takes up to 4 MB including base64, but videos go to OneDrive separately.
const MAX_PICTURE_BYTES = 2_900_000;
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const restricted = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "Choose media from this thread's workspace or its T3 attachments for review.",
});

const mediaAccess = Effect.fn("TeamsToolkit.mediaAccess")(function* () {
  const context = yield* loadCaller();
  const { caller, threads, limits, scope } = context;
  if (
    limits.runtimeMode === "full-access" &&
    (scope.runtimeModeCeiling ?? "full-access") === "full-access" &&
    fencingLinkOrigin(context) === undefined
  )
    return undefined;
  if (caller === undefined) return yield* restricted;
  const fs = yield* FileSystem.FileSystem;
  const config = yield* ServerConfig.ServerConfig;
  const projects = yield* ProjectService.ProjectService;
  const workspace =
    caller.worktreePath ??
    Option.getOrUndefined(
      yield* projects.getById(caller.projectId).pipe(Effect.mapError(unavailable)),
    )?.workspaceRoot;
  const root = workspace && (yield* fs.realPath(workspace).pipe(Effect.mapError(unavailable)));
  const attachments = (yield* fs.exists(config.attachmentsDir).pipe(Effect.mapError(unavailable)))
    ? yield* fs.realPath(config.attachmentsDir).pipe(Effect.mapError(unavailable))
    : undefined;
  const owned = yield* Effect.cached(
    Effect.gen(function* () {
      const { messages, turnItems } = yield* threads
        .getThreadRecords(caller.id, ["messages", "turnItems"], { turnItemTypes: ["dynamic_tool"] })
        .pipe(Effect.mapError(unavailable));
      return {
        files: new Set(
          messages.flatMap(({ attachments }) => (attachments ?? []).map(attachmentRelativePath)),
        ),
        recordings: new Set(
          threadHtmlRenderAttachmentIds(
            caller.id,
            turnItems.filter((item) => item.type === "dynamic_tool"),
          ),
        ),
      };
    }),
  );
  return Effect.fn("TeamsToolkit.canReadMedia")(function* (file: string) {
    const path = yield* Path.Path;
    if (attachments && isWithinRoot(path, file, attachments)) {
      const relative = path.relative(attachments, file);
      const { files, recordings } = yield* owned;
      return (
        files.has(relative) ||
        (path.basename(relative) === relative && recordings.has(path.parse(relative).name))
      );
    }
    return !!root && isWithinRoot(path, file, root);
  });
});

export const videoDigest = Effect.fn("TeamsToolkit.videoDigest")(function* (bytes: Uint8Array) {
  const digest = yield* Digest.Digest;
  return Hex.encode(yield* digest.digest(Digest.sha256, bytes).pipe(Effect.orDie));
});

export const mediaOf = Effect.fn("TeamsToolkit.mediaOf")(function* (markdown: string) {
  const found = teamsMessagePictures(markdown);
  if ("problem" in found) return yield* invalid(found.problem);
  const pictures: Array<TeamsPicture> = [];
  const videos: Array<NonNullable<TeamsOutgoingMessage["videos"]>[number]> = [];
  const contents: Array<Uint8Array> = [];
  const allowed = found.paths.length === 0 ? undefined : yield* mediaAccess();
  const path = yield* Path.Path;
  const fs = yield* FileSystem.FileSystem;
  let pictureBytes = 0;
  let videoBytes = 0;
  yield* Effect.forEach(found.paths, (source, index) =>
    Effect.scoped(
      Effect.gen(function* () {
        const requested = Result.getOrElse(
          Result.try(() => decodeURIComponent(source)),
          () => source,
        );
        const unreadable = invalid(
          `Use an absolute path to a readable PNG, JPEG, GIF or MP4 file: ${requested}`,
        );
        if (!path.isAbsolute(requested)) return yield* unreadable;
        const file = yield* fs
          .realPath(requested)
          .pipe(Effect.mapError(() => (allowed ? restricted : unreadable)));
        if (allowed && !(yield* allowed(file))) return yield* restricted;
        const opened = yield* openMediaFile(file).pipe(Effect.mapError(() => unreadable));
        if (!opened) return yield* unreadable;
        const size = Number(opened.info.size);
        const video = path.extname(requested).toLowerCase() === ".mp4";
        if (video) {
          videoBytes += size;
          if (videoBytes > PROVIDER_SEND_TURN_MAX_FILE_BYTES)
            return yield* invalid("Use at most 50 MiB of MP4 video per card.");
        } else {
          pictureBytes += size;
          if (pictureBytes > MAX_PICTURE_BYTES)
            return yield* invalid("Teams takes at most 2.9 MB of pictures in a message.");
        }
        const bytes = yield* Effect.tryPromise({
          try: () => opened.handle.readFile(),
          catch: () => unreadable,
        });
        if (bytes.length !== size)
          return yield* invalid(`${requested} changed during review. Preview it again.`);
        if (video) {
          if (
            bytes.length < 16 ||
            !/^ftyp(?:iso.|mp4[12]|avc1|M4V |dash)$/.test(bytes.toString("latin1", 4, 12))
          )
            return yield* unreadable;
          videos.push({
            index,
            name: path.basename(requested),
            sizeBytes: size,
            sha256: yield* videoDigest(bytes),
          });
          contents.push(bytes);
        } else {
          const mimeType = imageMimeTypeFromBytes(bytes);
          if (mimeType === null || mimeType === "image/webp") return yield* unreadable;
          pictures.push({ mimeType, base64: Base64.encode(bytes) });
        }
      }),
    ),
  );
  return { pictures, videos, contents, needsReview: allowed !== undefined || videos.length > 0 };
});
