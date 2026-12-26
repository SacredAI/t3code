import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { TeamsOutgoingMessage, TeamsPicture } from "@t3tools/contracts/teams";
import { imageMimeTypeFromBytes } from "@t3tools/shared/image";
import { teamsMessagePictures } from "@t3tools/shared/teamsMessage";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Digest from "effect/crypto/Digest";
import * as Base64 from "effect/encoding/Base64";
import * as Hex from "effect/encoding/Hex";

import { openMediaFile } from "../../../assets/MediaFile.ts";
import { loadCaller } from "../../threadAccess.ts";

// Graph takes up to 4 MB including base64, but videos go to OneDrive separately.
const MAX_PICTURE_BYTES = 2_900_000;
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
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
  if (found.paths.length && (yield* loadCaller()).limits.runtimeMode !== "full-access") {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Only full-access threads can send media.",
    });
  }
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
        const file = yield* fs.realPath(requested).pipe(Effect.mapError(() => unreadable));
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
  return { pictures, videos, contents, needsReview: videos.length > 0 };
});
