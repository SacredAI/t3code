import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { create } from "zustand";

/** By runtime tab id, the tabs where the person or an agent turned Annotate on or off. */
const useAnnotateTabs = create<Readonly<Record<string, boolean>>>()(() => ({}));

export const setAnnotateTab = (tabId: string, on: boolean): void =>
  useAnnotateTabs.setState({ [tabId]: on });

/**
 * Annotate starts on. A tab an agent opened starts without it, since the overlay would take the
 * agent's clicks, and so does a popup, since its opener's page only opens one for a real click.
 */
export function useAnnotateTab(
  tabId: string | null,
  snapshot: Pick<PreviewSessionSnapshot, "automationOwner" | "openerTabId"> | null,
): boolean {
  const chosen = useAnnotateTabs((tabs) => (tabId === null ? undefined : tabs[tabId]));
  return chosen ?? (snapshot?.automationOwner === undefined && snapshot?.openerTabId === undefined);
}
