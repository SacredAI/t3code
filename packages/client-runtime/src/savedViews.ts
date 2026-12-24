import type { IssueInvolvement } from "@t3tools/contracts/issue";
import type { PullRequestInvolvement } from "@t3tools/contracts/pullRequest";
import * as Schema from "effect/Schema";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

export const SAVED_VIEW_NAME_MAX_LENGTH = 80;

export const SavedViewIdentity = Schema.Struct({
  id: Schema.String.check(Schema.isMinLength(1)),
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(SAVED_VIEW_NAME_MAX_LENGTH)),
});

export function savedViewNameError(
  name: string,
  views: ReadonlyArray<typeof SavedViewIdentity.Type>,
  editingId?: string,
  resolve: M = mSource,
): string | null {
  const trimmed = name.trim();
  if (!trimmed) return resolve(msg("Enter a name for this view."));
  if (trimmed.length > SAVED_VIEW_NAME_MAX_LENGTH) {
    return resolve(msg`Use ${{ max: SAVED_VIEW_NAME_MAX_LENGTH }} characters or fewer.`);
  }
  return views.some(
    (view) => view.id !== editingId && view.name.toLowerCase() === trimmed.toLowerCase(),
  )
    ? resolve(msg("A view with this name already exists."))
    : null;
}

/**
 * Open pull request views a client lists until its user saves, changes or deletes one. Names are
 * `msg()` text.
 */
export const PULL_REQUEST_STARTER_VIEWS: ReadonlyArray<{
  readonly id: string;
  readonly name: string;
  readonly involvement: PullRequestInvolvement;
  readonly draftsOnly: boolean;
}> = [
  {
    id: "starter:my-open-prs",
    name: msg("My Open PRs"),
    involvement: "authored",
    draftsOnly: false,
  },
  {
    id: "starter:my-draft-prs",
    name: msg("My Draft PRs"),
    involvement: "authored",
    draftsOnly: true,
  },
  {
    id: "starter:prs-requesting-my-review",
    name: msg("PRs Requesting My Review"),
    involvement: "reviewing",
    draftsOnly: false,
  },
];

/** Open issue views a client lists until its user saves, changes or deletes one. */
export const ISSUE_STARTER_VIEWS: ReadonlyArray<{
  readonly id: string;
  readonly name: string;
  readonly involvement: IssueInvolvement;
}> = [
  {
    id: "starter:issues-assigned-to-me",
    name: msg("Issues Assigned to Me"),
    involvement: "assigned",
  },
  { id: "starter:my-open-issues", name: msg("My Open Issues"), involvement: "authored" },
];

/** The issue starters as apps/mobile and apps/mobile-nitro store saved issue views. */
export const issueStarterViews = (resolve: M) =>
  ISSUE_STARTER_VIEWS.map(({ id, name, involvement }) => ({
    id,
    name: resolve(name),
    query: "",
    state: "open" as const,
    involvement,
    sort: "updated" as const,
    labels: [],
    assignee: null,
  }));

/** The view a list shows as chosen: the one picked or last matched, else the first match. */
export function savedViewSelection<View extends { readonly id: string }>(
  views: ReadonlyArray<View>,
  selectedId: string | null,
  matches: (view: View) => boolean,
): { readonly view: View | undefined; readonly modified: boolean } {
  const selected = views.find((view) => view.id === selectedId);
  if (selected) return { view: selected, modified: !matches(selected) };
  return { view: views.find(matches), modified: false };
}
