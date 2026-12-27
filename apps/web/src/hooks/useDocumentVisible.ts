import { useSyncExternalStore } from "react";

import { isPageInView, subscribePageInView } from "../lib/documentActivity";
import { useOwnerWindow } from "../lib/ownerWindow";

/** Whether this window's page is showing, so a live view can stop polling while it is not. */
export function useDocumentVisible(): boolean {
  const view = useOwnerWindow();
  return useSyncExternalStore(
    (listener) => subscribePageInView(listener, view),
    () => isPageInView(view),
  );
}
