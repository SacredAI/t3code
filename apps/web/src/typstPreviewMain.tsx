import "./i18n/initializeI18n";
import { TypstPageEvent, TypstPageState } from "@t3tools/shared/typstPreviewPage";
import * as Schema from "effect/Schema";
import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "@fontsource-variable/inter";
import "./index.css";
import { FileSurfaceLoading } from "./components/files/fileSurfaceChrome";
import { TypstDocument } from "./components/files/TypstDocument";
import { SharedTooltipProvider } from "./components/ui/shared-tooltip";
import { I18nProvider } from "./i18n/I18nProvider";
import { startI18n, whenLocaleReady } from "./i18n/runtime";
import { refreshTheme } from "./hooks/useTheme";

declare global {
  interface Window {
    /** Set by the WebView of either mobile app. */
    ReactNativeWebView?: { postMessage: (data: string) => void };
  }
}

const isPageState = Schema.is(TypstPageState);
const encodeEvent = Schema.encodeSync(Schema.fromJsonString(TypstPageEvent));
const post = (event: TypstPageEvent) => window.ReactNativeWebView?.postMessage(encodeEvent(event));

function TypstPreviewPage() {
  const [state, setState] = useState<TypstPageState | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Takes the state the native app posts to this page.
  useEffect(() => {
    const onMessage = ({ data }: MessageEvent<unknown>) => {
      if (isPageState(data)) setState(data);
    };
    window.addEventListener("message", onMessage);
    post({ type: "ready" });
    return () => window.removeEventListener("message", onMessage);
  }, []);
  if (state === null) return <FileSurfaceLoading />;
  const { documentPath, pages } = state;
  return (
    <TypstDocument
      problems={state.problems}
      pages={
        pages && {
          viewer: { src: pages.relativeUrl, revision: pages.revision, title: documentPath },
          comments: state.comments,
          onComment: state.commentable
            ? ({ page, quote, prefix, suffix, start, end }) =>
                post({
                  type: "comment",
                  passage: { documentPath, page, quote, prefix, suffix },
                  start,
                  end,
                })
            : undefined,
          onDelete: (commentId) => post({ type: "delete", commentId }),
        }
      }
    />
  );
}

const root = document.getElementById("t3-typst-preview");
if (root) {
  refreshTheme();
  startI18n();
  void whenLocaleReady().then(() =>
    createRoot(root).render(
      <I18nProvider>
        <SharedTooltipProvider>
          <TypstPreviewPage />
        </SharedTooltipProvider>
      </I18nProvider>,
    ),
  );
}
