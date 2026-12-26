import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { TeamsOutgoingMessage } from "@t3tools/contracts/teams";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { ATTACHMENT_UPLOAD_ROUTE_PREFIX } from "../../../assets/AttachmentUpload.ts";
import * as PendingUploadOwners from "../../../assets/PendingUploadOwners.ts";
import {
  parseThreadSegmentFromAttachmentId,
  resolveAttachmentPathById,
} from "../../../attachmentStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as PeerLinks from "../../../peer/PeerLinks.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import { AttachmentToolkit } from "../attachment/tools.ts";
import { videoDigest } from "./media.ts";

const failed = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });
type Videos = NonNullable<TeamsOutgoingMessage["videos"]>;

// Send the bytes through the peer's signed upload route, outside the MCP request.
export const stageVideos = Effect.fn("TeamsToolkit.stageVideos")(function* (
  target: EnvironmentId,
  videos: Videos,
  contents: ReadonlyArray<Uint8Array>,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const peers = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
  const links = yield* Effect.serviceOption(PeerLinks.PeerLinks);
  if (Option.isNone(peers) || Option.isNone(links))
    return yield* failed("Cannot reach the Teams sending machine.");
  const resolved = yield* links.value
    .resolve(target)
    .pipe(Effect.mapError((error) => failed(error.message)));
  const http = yield* HttpClient.HttpClient;
  return yield* Effect.forEach(videos, (video, index) =>
    Effect.gen(function* () {
      const prepared = yield* Effect.acquireRelease(
        peers.value.call(scope, AttachmentToolkit.tools.t3_attachment_prepare_upload, target, {
          upload: {
            type: "file",
            name: video.name,
            mimeType: "video/mp4",
            sizeBytes: video.sizeBytes,
          },
        }),
        ({ attachmentId }) =>
          peers.value
            .call(scope, AttachmentToolkit.tools.t3_attachment_discard, target, { attachmentId })
            .pipe(
              Effect.catch((error) =>
                Effect.logWarning(
                  "Could not discard the staged Teams video.",
                  attachmentId,
                  error.message,
                ),
              ),
            ),
      );
      if (!prepared.relativeUrl.startsWith(`${ATTACHMENT_UPLOAD_ROUTE_PREFIX}/`))
        return yield* failed("Invalid video upload route.");
      const response = yield* http
        .execute(
          HttpClientRequest.post(`${resolved.url}${prepared.relativeUrl}`).pipe(
            HttpClientRequest.bodyUint8Array(contents[index]!, "video/mp4"),
          ),
        )
        .pipe(
          Effect.mapError(() =>
            failed(`Could not transfer ${video.name} to the Teams sending machine.`),
          ),
        );
      if (response.status !== 204)
        return yield* failed(
          `The sending machine declined ${video.name} (HTTP ${response.status}).`,
        );
      return prepared.attachmentId;
    }),
  );
});

export const readStagedVideos = Effect.fn("TeamsToolkit.readStagedVideos")(function* (
  videos: Videos,
  ids: ReadonlyArray<string>,
) {
  if (videos.length !== ids.length) return yield* failed("Missing Teams video uploads.");
  const owners = yield* PendingUploadOwners.PendingUploadOwners;
  const owner = McpInvocationContext.pendingUploadOwner(
    yield* McpInvocationContext.McpInvocationContext,
  );
  const config = yield* ServerConfig.ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  let total = 0;
  return yield* Effect.forEach(ids, (attachmentId, index) =>
    Effect.gen(function* () {
      const video = videos[index]!;
      const invalid = failed(
        `Could not verify the approved upload of ${video.name}. Nothing was sent.`,
      );
      total += video.sizeBytes;
      if (
        total > PROVIDER_SEND_TURN_MAX_FILE_BYTES ||
        parseThreadSegmentFromAttachmentId(attachmentId) !== "pending" ||
        !owners.owns(attachmentId, owner)
      )
        return yield* invalid;
      const file = resolveAttachmentPathById({
        attachmentsDir: config.attachmentsDir,
        attachmentId,
      });
      if (file === null) return yield* invalid;
      const info = yield* fs.stat(file).pipe(Effect.mapError(() => invalid));
      if (Number(info.size) !== video.sizeBytes) return yield* invalid;
      const bytes = yield* fs.readFile(file).pipe(Effect.mapError(() => invalid));
      if ((yield* videoDigest(bytes)) !== video.sha256) return yield* invalid;
      return bytes;
    }),
  );
});
