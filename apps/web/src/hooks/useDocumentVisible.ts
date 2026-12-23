import { useSyncExternalStore } from "react";

function subscribe(onStoreChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", onStoreChange);
  return () => document.removeEventListener("visibilitychange", onStoreChange);
}

function readVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

const readServerVisible = () => true;

/** Whether this window's page is showing, so a live view can stop polling while it is not. */
export function useDocumentVisible(): boolean {
  return useSyncExternalStore(subscribe, readVisible, readServerVisible);
}
