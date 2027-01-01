// Spelled unlike PickPreload.ts spells it, which the bundle resolves to this module.
import { previewAnnotationStyles as styles } from "../preview/AnnotationStyles.generated.ts";
import {
  ANNOTATION_CAPTURED_CHANNEL,
  ANNOTATION_SEND_ENABLED_CHANNEL,
  CANCEL_PICK_CHANNEL,
  ELEMENT_PICKED_CHANNEL,
  START_PICK_CHANNEL,
} from "./GuestProtocol.ts";

// The server's side is apps/server/src/preview/PageAnnotation.ts.
declare const __t3AnnotationSend: (message: string) => void;

type Listener = (event: null, ...args: ReadonlyArray<unknown>) => void;

const listeners = new Map<string, Set<Listener>>();
const elements = new Map<
  number,
  { readonly element: Element; readonly settle: (context: unknown) => void }
>();
let nextElement = 0;

const receive = (channel: string, ...args: ReadonlyArray<unknown>) => {
  for (const listener of listeners.get(channel) ?? []) listener(null, ...args);
};

/**
 * This module supplies the desktop imports of PickPreload.ts in a page the server streams
 * (see apps/server/scripts/annotationOverlay.ts).
 * Only what the person submits, or Esc, concerns the server; the rest reports to a desktop window.
 */
export const ipcRenderer = {
  on: (channel: string, listener: Listener) => {
    const channelListeners = listeners.get(channel) ?? new Set();
    listeners.set(channel, channelListeners.add(listener));
  },
  off: (channel: string, listener: Listener) => {
    listeners.get(channel)?.delete(listener);
  },
  send: (channel: string, ...args: ReadonlyArray<unknown>) => {
    if (channel === ELEMENT_PICKED_CHANNEL)
      __t3AnnotationSend(JSON.stringify({ type: "picked", args }));
  },
  sendToHost: () => {},
};

export function installRecordingCursor(): never {
  throw new Error("The server draws the recording cursor in its encoder.");
}

/** The page's own world is out of reach from here, so the server asks it about the element. */
export const pageWorld = {
  elementContext: (element: Element) =>
    new Promise<unknown>((settle) => {
      const id = nextElement++;
      elements.set(id, { element, settle });
      __t3AnnotationSend(JSON.stringify({ type: "element", id }));
    }),
};

/** Chromium draws a select's native popup outside the page, where the stream never shows it. */
export const previewAnnotationStyles = `${styles}
select, ::picker(select) { appearance: base-select !important; }
select { align-items: center; }
::picker(select) {
  padding: 4px;
  border: 1px solid var(--t3-border);
  border-radius: calc(var(--t3-radius) - 2px);
  background: var(--t3-popover);
  color: var(--t3-popover-foreground);
}
option { border-radius: calc(var(--t3-radius) - 4px); }`;

Object.assign(globalThis, {
  __t3Annotation: {
    start: (theme: unknown, sendEnabled: boolean, shown: boolean) =>
      receive(START_PICK_CHANNEL, theme, sendEnabled, undefined, shown),
    cancel: () => receive(CANCEL_PICK_CHANNEL),
    captured: () => receive(ANNOTATION_CAPTURED_CHANNEL),
    setSendEnabled: (enabled: boolean) => receive(ANNOTATION_SEND_ENABLED_CHANNEL, enabled),
    element: (id: number) => elements.get(id)?.element,
    settleElement: (id: number, context: unknown) => {
      elements.get(id)?.settle(context);
      elements.delete(id);
    },
  },
});
