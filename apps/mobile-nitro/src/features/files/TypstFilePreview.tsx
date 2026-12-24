import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { passageReviewCommentTarget } from "@t3tools/shared/reviewCommentFormat";
import {
  readTypstPageEvent,
  type TypstPageEvent,
  typstPageState,
  typstPreviewPageUrl,
} from "@t3tools/shared/typstPreviewPage";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { formatQueryError } from "../../state/forge.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { pendingReviewCommentsAtom, removeReviewComment } from "../../state/reviewComments.ts";
import { environmentSession } from "../../state/server.ts";
import { typstEnvironment } from "../../state/typst.ts";
import { type PostToPage, WebView } from "../../ui/WebView.tsx";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { reviewCommentSelectionAtom } from "../review/reviewCommentSelection.ts";
import { buildSourceCommentLines, splitSourceFileLines } from "./SourceView.tsx";

/** apps/mobile's TypstFilePreview: the server's Typst page, open for comments. */
export function TypstFilePreview(props: {
  readonly threadRef: ScopedThreadRef;
  readonly cwd: string;
  readonly path: string;
}) {
  const { threadRef, cwd, path } = props;
  const { environmentId } = threadRef;
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const previewAtom = typstEnvironment.preview({ environmentId, input: { cwd, path } });
  const result = useAtomValue(previewAtom);
  const preview = AsyncResult.getOrElse(result, () => null);
  const connection = useAtomValue(environmentSession.preparedConnectionValueAtom(environmentId));
  const comments = useAtomValue(pendingReviewCommentsAtom(threadRef));
  const post = useRef<PostToPage | null>(null);
  // Counts loads, since a page that starts over needs its state again.
  const [loads, setLoads] = useState(0);
  const [generation, setGeneration] = useState(0);
  const [failed, setFailed] = useState(false);
  const message =
    preview &&
    JSON.stringify(
      typstPageState(
        path,
        preview,
        comments.map(({ record }) => record),
      ),
    );
  useEffect(() => {
    if (loads > 0 && message !== null) post.current?.(JSON.parse(message));
  }, [loads, message]);

  const comment = async ({
    passage,
    start,
    end,
  }: Extract<TypstPageEvent, { readonly type: "comment" }>) => {
    const located = await runAtomCommand(appAtomRegistry, typstEnvironment.locate, {
      environmentId,
      input: { cwd, path, start, end },
    });
    appAtomRegistry.set(reviewCommentSelectionAtom, {
      scope: { key: JSON.stringify([environmentId, threadRef.threadId, path]), content: null },
      target: passageReviewCommentTarget(
        passage,
        located._tag === "Success" ? located.value : null,
        (contents) => buildSourceCommentLines(splitSourceFileLines(contents)),
      ),
      pending: null,
    });
    navigation.push("ThreadReviewComment", { ...threadRef });
  };
  const onEvent = (event: TypstPageEvent | null) => {
    if (event?.type === "ready") setLoads((count) => count + 1);
    else if (event?.type === "comment") void comment(event);
    else if (event?.type === "delete") removeReviewComment(threadRef, event.commentId);
  };

  if (failed || result._tag === "Failure") {
    return (
      <ListMessage
        icon="exclamationmark.triangle"
        title={m(msg("Preview unavailable"))}
        detail={
          result._tag === "Failure"
            ? formatQueryError(result.cause)
            : m(msg("The file could not be rendered."))
        }
        actionLabel={m(msg("Try again"))}
        onAction={() => {
          setLoads(0);
          setFailed(false);
          appAtomRegistry.refresh(previewAtom);
        }}
      />
    );
  }
  if (connection._tag === "None" || preview === null) {
    return <ListMessage icon="ellipsis" title={m(msg("Loading file..."))} />;
  }
  return (
    <View layout={{ flex: 1 }}>
      <WebView
        key={generation}
        source={{ url: typstPreviewPageUrl(connection.value.httpBaseUrl) }}
        opensLinksExternally
        onMessage={(data) => onEvent(readTypstPageEvent(data))}
        onAttach={(send) => {
          post.current = send;
          return () => {
            post.current = null;
          };
        }}
        onLoadError={() => setFailed(true)}
        onTerminate={() => setGeneration((value) => value + 1)}
        layout={{ flex: 1 }}
      />
    </View>
  );
}
