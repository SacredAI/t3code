import { useNavigation } from "@react-navigation/native";
import { scopedThreadKey } from "../../lib/scopedEntities";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import { passageReviewCommentTarget } from "@t3tools/shared/reviewCommentFormat";
import {
  readTypstPageEvent,
  type TypstPageEvent,
  typstPageState,
  typstPreviewPageUrl,
} from "@t3tools/shared/typstPreviewPage";
import * as Option from "effect/Option";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { WebView } from "react-native-webview";

import { EmptyState } from "../../components/ui/EmptyState";
import { useContentBottomInset, useContentTopInset } from "../../components/ui/useBarInset";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { useEnvironmentQuery } from "../../state/query";
import { usePreparedConnection } from "../../state/session";
import { typstEnvironment } from "../../state/typst";
import { useAtomCommand } from "../../state/use-atom-command";
import { setComposerDraftText, useComposerDraft } from "../../state/use-composer-drafts";
import { setReviewCommentTarget } from "../review/reviewCommentSelection";
import { FilePreviewLoading } from "./FilePreviewFeedback";
import { nativeSourceCommentLines } from "./nativeSourceFileAdapter";

/** A Typst document on the server's page, which reports the passages the reader comments on. */
export function TypstFilePreview(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly cwd: string;
  readonly path: string;
}) {
  const { environmentId, threadId, cwd, path } = props;
  const gt = useGT();
  const header = useContentTopInset();
  const bottom = useContentBottomInset();
  const navigation = useNavigation();
  const connection = usePreparedConnection(environmentId);
  const preview = useEnvironmentQuery(
    typstEnvironment.preview({ environmentId, input: { cwd, path } }),
  );
  const locate = useAtomCommand(typstEnvironment.locate, "typst passage source");
  const draftKey = threadId === null ? null : scopedThreadKey(environmentId, threadId);
  const draft = useComposerDraft(draftKey);
  const webView = useRef<WebView<object>>(null);
  // Counts loads, since a page that starts over needs its state again.
  const [loads, setLoads] = useState(0);
  const [failed, setFailed] = useState(false);
  const message =
    preview.data &&
    JSON.stringify(
      typstPageState(path, preview.data, draftKey === null ? null : (draft.context?.records ?? [])),
    );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- posts the document and its comments to the WebView's page
  useEffect(() => {
    if (loads === 0 || message === null) return;
    webView.current?.injectJavaScript(`window.postMessage(${message}, "*"); true;`);
  }, [loads, message]);

  const comment = async ({
    passage,
    start,
    end,
  }: Extract<TypstPageEvent, { readonly type: "comment" }>) => {
    if (threadId === null) return;
    const located = await locate({ environmentId, input: { cwd, path, start, end } });
    setReviewCommentTarget(
      { key: JSON.stringify([environmentId, threadId, path]), content: null },
      passageReviewCommentTarget(
        passage,
        located._tag === "Success" ? located.value : null,
        (contents) => nativeSourceCommentLines(contents.split(/\r\n|\r|\n/)),
      ),
    );
    navigation.navigate("ThreadReviewComment", { environmentId, threadId });
  };
  const onEvent = (event: TypstPageEvent | null) => {
    if (event?.type === "ready") setLoads((count) => count + 1);
    else if (event?.type === "comment") void comment(event);
    else if (event?.type === "delete" && draftKey !== null) {
      setComposerDraftText(
        draftKey,
        replaceComposerContextReferences(draft.text, ({ contextId, source }) =>
          contextId === event.commentId ? "" : source,
        ),
      );
    }
  };

  if (failed || preview.error !== null) {
    return (
      <View className="flex-1 items-center justify-center bg-sheet px-6">
        <EmptyState
          title={gt`Preview unavailable`}
          detail={preview.error ?? gt`The file could not be rendered.`}
          actionLabel={gt`Try again`}
          onAction={() => {
            setLoads(0);
            setFailed(false);
            preview.refresh();
          }}
        />
      </View>
    );
  }
  if (Option.isNone(connection) || preview.data === null) {
    return <FilePreviewLoading message={gt`Loading file...`} />;
  }
  const page = typstPreviewPageUrl(connection.value.httpBaseUrl);
  return (
    <View
      className="flex-1 bg-sheet"
      style={{ flex: 1, paddingTop: header, paddingBottom: bottom }}
    >
      <WebView
        ref={webView}
        source={{ uri: page }}
        originWhitelist={["*"]}
        accessibilityLabel={path}
        allowFileAccess={false}
        mixedContentMode="never"
        textZoom={100}
        onMessage={(event) => onEvent(readTypstPageEvent(event.nativeEvent.data))}
        onShouldStartLoadWithRequest={(request) => request.url.split("#", 1)[0] === page}
        onOpenWindow={(event) => {
          void tryOpenWebLink(event.nativeEvent.targetUrl, "file-preview");
        }}
        onContentProcessDidTerminate={() => webView.current?.reload()}
        onError={() => setFailed(true)}
        onHttpError={(event) => {
          if (event.nativeEvent.url.split("#", 1)[0] === page) setFailed(true);
        }}
        startInLoadingState
        renderLoading={() => <FilePreviewLoading message={gt`Loading file...`} />}
        style={{ flex: 1, backgroundColor: "transparent" }}
      />
    </View>
  );
}
