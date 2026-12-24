import type {
  PreviewAnnotationPayload,
  PreviewAnnotationRect,
  PreviewAnnotationScreenshot,
  PreviewAnnotationSubmission,
} from "@t3tools/contracts/ipc";
import type { CDPSession } from "playwright-core";

import { annotationOverlay } from "./annotationOverlay.ts";
import { answered, captureViewport, pngSize } from "./ServerBrowserPage.ts";

const WORLD = "t3-preview-annotation";
const BINDING = "__t3AnnotationSend";
const ELEMENTS = "t3-preview-annotation-elements";
/** Keeps a PNG of photos, base64 included, well under the 8 MB a viewer's socket may hold. */
const SCREENSHOT_MAX_PIXELS = 1_500_000;
/** A dialog or a busy page answers late; whoever acts on the page next must not wait for it. */
const CANCEL_WAIT_MS = 1_000;

/** The overlay's messages, from apps/desktop/src/preview/StreamedGuest.ts. */
type Message =
  | { readonly type: "element"; readonly id: number }
  | {
      readonly type: "picked";
      readonly args:
        | readonly [null]
        | readonly [
            PreviewAnnotationPayload,
            PreviewAnnotationRect,
            PreviewAnnotationSubmission,
            number,
          ];
    };

const objectIdOf = ({ objectId, type }: { objectId?: string; type: string }) => {
  if (objectId === undefined) throw new Error(`Expected a picked element, got ${type}.`);
  return objectId;
};

interface Pick {
  /** Null until the page the overlay goes on is known. */
  contextId: number | null;
  sendEnabled: boolean;
  /** What the viewer is told if the page leaves now. */
  interrupted: unknown;
  readonly end: (result: unknown) => void;
}

/**
 * Puts the desktop app's annotation overlay on a page this server streams, one at a time. It runs
 * in an isolated world, so page script can neither read it nor submit an annotation itself.
 */
export const makePageAnnotation = (
  cdp: CDPSession,
  options: {
    readonly withCaptureLock: <A>(capture: () => Promise<A>) => Promise<A>;
    readonly onError: (cause: unknown) => void;
  },
) => {
  let active: Pick | null = null;

  const finish = (pick: Pick, result: unknown) => {
    if (active !== pick) return;
    active = null;
    pick.end(result);
  };

  const call = async (contextId: number, method: string, ...args: ReadonlyArray<unknown>) => {
    const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", {
      executionContextId: contextId,
      functionDeclaration: `(...args) => __t3Annotation.${method}(...args)`,
      arguments: args.map((value) => ({ value })),
      objectGroup: ELEMENTS,
    });
    if (exceptionDetails)
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result;
  };

  /**
   * On a page from its start, the overlay's key listeners run before the page's own, which then
   * never see what is typed into a comment.
   */
  const install = async () => {
    const { overlay } = await annotationOverlay();
    await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
      source: overlay,
      worldName: WORLD,
      runImmediately: true,
    });
  };

  const begin = async (pick: Pick, theme: unknown, takeFocus: boolean) => {
    const { frame } = (await cdp.send("Page.getFrameTree")).frameTree;
    try {
      // Chromium keeps one world per name and document, so this is the installed overlay's.
      const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
        frameId: frame.id,
        worldName: WORLD,
      });
      // Without Runtime.enable, a binding reaches only the worlds that exist when it is added.
      await cdp.send("Runtime.addBinding", { name: BINDING, executionContextName: WORLD });
      await cdp.send("Runtime.evaluate", {
        contextId: executionContextId,
        expression: `document.readyState === "loading" &&
          new Promise((resolve) => document.addEventListener("DOMContentLoaded", () => resolve(), { once: true }))`,
        awaitPromise: true,
      });
      if (active !== pick) return;
      pick.contextId = executionContextId;
      await call(executionContextId, "start", theme, pick.sendEnabled, takeFocus);
    } catch (cause) {
      // A page that leaves takes its worlds away before Chromium announces the next one.
      const current = await cdp.send("Page.getFrameTree");
      if (current.frameTree.frame.loaderId === frame.loaderId) throw cause;
      finish(pick, pick.interrupted);
    }
  };

  const describeElement = async (contextId: number, id: number) => {
    const { describeElement: functionDeclaration } = await annotationOverlay();
    const objectId = objectIdOf(await call(contextId, "element", id));
    const { node } = await cdp.send("DOM.describeNode", { objectId });
    const { object } = await cdp.send("DOM.resolveNode", {
      backendNodeId: node.backendNodeId,
      objectGroup: ELEMENTS,
    });
    const { result, exceptionDetails } = await cdp.send("Runtime.callFunctionOn", {
      objectId: objectIdOf(object),
      functionDeclaration,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails)
      throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };

  const screenshot = async (
    rect: PreviewAnnotationRect,
    devicePixelRatio: number,
  ): Promise<PreviewAnnotationScreenshot | null> => {
    const { cssVisualViewport: view } = await cdp.send("Page.getLayoutMetrics");
    const x = Math.max(0, rect.x);
    const y = Math.max(0, rect.y);
    const width = Math.min(view.clientWidth, rect.x + rect.width) - x;
    const height = Math.min(view.clientHeight, rect.y + rect.height) - y;
    if (width <= 0 || height <= 0) return null;
    const pixels = width * height * devicePixelRatio ** 2;
    const png = await options.withCaptureLock(() =>
      captureViewport(cdp, {
        format: "png",
        // A clip is relative to the document, the overlay's rectangle to the viewport.
        clip: {
          x: view.pageX + x,
          y: view.pageY + y,
          width,
          height,
          scale: Math.min(1, Math.sqrt(SCREENSHOT_MAX_PIXELS / pixels)),
        },
      }),
    );
    return {
      dataUrl: `data:image/png;base64,${png}`,
      ...pngSize(png),
      cropRect: { x, y, width, height },
    };
  };

  const onMessage = async (pick: Pick, contextId: number, message: Message) => {
    if (message.type === "element") {
      const context = await describeElement(contextId, message.id).catch((cause: unknown) => {
        options.onError(cause);
        return null;
      });
      // Without a context the overlay falls back to the element's HTML.
      await call(contextId, "settleElement", message.id, context);
      await cdp.send("Runtime.releaseObjectGroup", { objectGroup: ELEMENTS });
      return;
    }
    const [annotation, rect, submission, devicePixelRatio] = message.args;
    if (annotation === null) return finish(pick, null);
    const withoutScreenshot = { annotation, submission, screenshotFailed: true };
    pick.interrupted = withoutScreenshot;
    const captured = await screenshot(rect, devicePixelRatio).catch((cause: unknown) => {
      options.onError(cause);
      return null;
    });
    if (active !== pick) return;
    finish(
      pick,
      captured
        ? { annotation: { ...annotation, screenshot: captured }, submission }
        : withoutScreenshot,
    );
    await call(contextId, "captured");
  };

  cdp.on("Runtime.bindingCalled", ({ name, payload, executionContextId }) => {
    const pick = active;
    if (name !== BINDING || pick?.contextId !== executionContextId) return;
    onMessage(pick, executionContextId, JSON.parse(payload) as Message).catch((cause: unknown) => {
      // Its page left, which has already ended the pick.
      if (active === pick) options.onError(cause);
    });
  });
  cdp.on("Page.frameNavigated", ({ frame }) => {
    if (!frame.parentId && active) finish(active, active.interrupted);
  });

  const cancel = async () => {
    const pick = active;
    if (!pick) return;
    finish(pick, pick.interrupted);
    if (pick.contextId === null) return;
    await answered(call(pick.contextId, "cancel"), CANCEL_WAIT_MS);
  };

  return {
    install,
    /**
     * `end` gets the annotation as PreviewAnnotationPickResult, "interrupted" when the page left or
     * the overlay was cancelled, or null when the person closed it or it could not start.
     */
    start: (
      input: {
        readonly theme: unknown;
        readonly sendEnabled: boolean;
        readonly takeFocus: boolean;
      },
      end: (result: unknown) => void,
    ) => {
      void cancel();
      const pick: Pick = {
        contextId: null,
        sendEnabled: input.sendEnabled,
        interrupted: "interrupted",
        end,
      };
      active = pick;
      begin(pick, input.theme, input.takeFocus).catch((cause: unknown) => {
        if (active !== pick) return;
        options.onError(cause);
        finish(pick, null);
      });
    },
    setSendEnabled: async (enabled: boolean) => {
      if (!active) return;
      active.sendEnabled = enabled;
      if (active.contextId !== null) await call(active.contextId, "setSendEnabled", enabled);
    },
    /** Resolves once the overlay is off the page, so that input reaches the page beneath it. */
    cancel,
  };
};
