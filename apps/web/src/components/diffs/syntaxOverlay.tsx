import { useAtomValue } from "@effect/atom-react";
import type { CodeViewItem, FileDiffMetadata, PostRenderPhase } from "@pierre/diffs";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestRef } from "@t3tools/contracts/pullRequest";
import type {
  ReviewDiffPreviewSource,
  ReviewSyntaxLine,
  ReviewSyntaxOverlay,
} from "@t3tools/contracts/review";
import * as Cause from "effect/Cause";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react";
import { InfoIcon, TriangleAlertIcon } from "lucide-react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { resolveFileDiffPath } from "~/lib/diffRendering";
import { pullRequestEnvironment } from "~/state/pullRequests";
import { reviewEnvironment } from "~/state/review";
import { Badge } from "../ui/badge";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

type SyntaxOverlayQuery =
  | {
      readonly kind: "review";
      readonly target: Parameters<typeof reviewEnvironment.syntaxOverlay>[0];
    }
  | {
      readonly kind: "pullRequest";
      readonly target: Parameters<typeof pullRequestEnvironment.syntaxOverlay>[0];
    };
type ReadyOverlay = Extract<ReviewSyntaxOverlay, { _tag: "ready" }>;

const overlaysAtom = Atom.family((key: string) => {
  const entries = JSON.parse(key) as ReadonlyArray<readonly [string, SyntaxOverlayQuery]>;
  return Atom.make(
    (get) =>
      new Map(
        entries.map(([path, query]) => [
          path,
          query.kind === "review"
            ? get(reviewEnvironment.syntaxOverlay(query.target))
            : get(pullRequestEnvironment.syntaxOverlay(query.target)),
        ]),
      ),
  );
});

export function useSyntaxOverlays(queries: ReadonlyArray<readonly [string, SyntaxOverlayQuery]>) {
  const overlays = useAtomValue(overlaysAtom(JSON.stringify(queries)));
  const onPostRender = useStableCallback(
    (container: HTMLElement, phase: PostRenderPhase, item: CodeViewItem<unknown>) => {
      const result =
        phase !== "unmount" && item.type === "diff"
          ? overlays.get(resolveFileDiffPath(item.fileDiff))
          : undefined;
      applySyntaxOverlay(
        container,
        result?._tag === "Success" && result.value._tag === "ready" ? result.value : undefined,
      );
    },
  );
  return {
    onPostRender,
    css: SYNTAX_OVERLAY_CSS,
    renderBadge: (file: FileDiffMetadata) => (
      <SyntaxOverlayBadge result={overlays.get(resolveFileDiffPath(file))} />
    ),
    // Redraw a file already on screen when its overlay arrives.
    key: (path: string) => {
      const result = overlays.get(path);
      if (result === undefined || result._tag === "Initial") return "";
      return result._tag === "Failure" ? "failure" : result.value._tag;
    },
  };
}

/** The paths a syntax diff compares, or null when one side is missing or has no patch yet. */
function comparedFile(fileDiff: FileDiffMetadata) {
  if (fileDiff.type !== "change" && fileDiff.type !== "rename-changed") return null;
  if (fileDiff.hunks.length === 0) return null;
  const newPath = resolveFileDiffPath(fileDiff);
  const oldPath = fileDiff.prevName
    ? resolveFileDiffPath({ ...fileDiff, name: fileDiff.prevName })
    : newPath;
  return { changeType: fileDiff.type, oldPath, newPath };
}

/** Queries for the loaded, edited files of a Git source. */
export function reviewSyntaxOverlayQueries({
  environmentId,
  cwd,
  source,
  files,
}: {
  environmentId: EnvironmentId | undefined;
  cwd: string | undefined;
  source: ReviewDiffPreviewSource | null;
  files: ReadonlyArray<FileDiffMetadata>;
}): Array<readonly [string, SyntaxOverlayQuery]> {
  if (environmentId === undefined || cwd === undefined || source === null) return [];
  return files.flatMap((fileDiff) => {
    const compared = comparedFile(fileDiff);
    if (compared === null) return [];
    const target = {
      environmentId,
      input: {
        cacheKey: source.diffHash,
        request: {
          cwd,
          sourceKind: source.kind,
          baseRef: source.baseRef,
          headRef: source.headRef,
          ...compared,
        },
      },
    };
    return [[compared.newPath, { kind: "review", target }] as const];
  });
}

/** Queries for edited pull request files; each reads both sides from the host. */
export function pullRequestSyntaxOverlayQueries({
  environmentId,
  reference,
  commit,
  cacheKey,
  files,
}: {
  environmentId: EnvironmentId;
  reference: PullRequestRef;
  commit: string | null;
  cacheKey: string;
  files: ReadonlyArray<FileDiffMetadata>;
}): Array<readonly [string, SyntaxOverlayQuery]> {
  return files.flatMap((fileDiff) => {
    const compared = comparedFile(fileDiff);
    if (compared === null) return [];
    const target = {
      environmentId,
      input: {
        cacheKey,
        request: { ...reference, ...(commit === null ? {} : { commit }), ...compared },
      },
    };
    return [[compared.newPath, { kind: "pullRequest", target }] as const];
  });
}

export type SyntaxOverlays = ReturnType<typeof useSyntaxOverlays>;

const HIGHLIGHT_NAMES = { old: "t3-syntax-deletion", new: "t3-syntax-addition" } as const;
const ROW_TYPES = { old: "change-deletion", new: "change-addition" } as const;

/** Goes in the diff's shadow root, where the highlighted text lives. */
const SYNTAX_OVERLAY_CSS = `
::highlight(${HIGHLIGHT_NAMES.new}) {
  background-color: var(--diffs-bg-addition-emphasis);
}
::highlight(${HIGHLIGHT_NAMES.old}) {
  background-color: var(--diffs-bg-deletion-emphasis);
}
:host([data-syntax-overlay]) [data-diff-span] {
  background-color: transparent;
}
[data-syntax-moved] {
  opacity: 0.5;
}`;

let highlights: Record<keyof typeof HIGHLIGHT_NAMES, Highlight> | null = null;
const appliedRanges = new WeakMap<HTMLElement, ReadonlyArray<Range>>();

function rowText(row: Element): string {
  return (row.textContent ?? "").replace(/\r?\n$/, "");
}

function textRange(row: Element, start: number, end: number): Range | null {
  const range = new Range();
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  let offset = 0;
  let started = false;
  for (let text = walker.nextNode(); text !== null; text = walker.nextNode()) {
    const length = text.nodeValue?.length ?? 0;
    if (!started && start < offset + length) {
      range.setStart(text, start - offset);
      started = true;
    }
    if (started && end <= offset + length) {
      range.setEnd(text, end - offset);
      return range;
    }
    offset += length;
  }
  return null;
}

/**
 * Marks only the tokens that changed and dims lines that only moved. Containers are reused across
 * files, so every render first clears what the last file left.
 */
function applySyntaxOverlay(fileContainer: HTMLElement, overlay: ReadyOverlay | undefined) {
  fileContainer.toggleAttribute("data-syntax-overlay", overlay !== undefined);
  const root = fileContainer.shadowRoot;
  if (root === null) return;
  for (const row of root.querySelectorAll("[data-syntax-moved]")) {
    row.removeAttribute("data-syntax-moved");
  }
  for (const range of appliedRanges.get(fileContainer) ?? []) {
    highlights?.old.delete(range);
    highlights?.new.delete(range);
  }
  appliedRanges.delete(fileContainer);
  if (overlay === undefined || typeof Highlight === "undefined" || !CSS.highlights) return;
  if (highlights === null) {
    highlights = { old: new Highlight(), new: new Highlight() };
    CSS.highlights.set(HIGHLIGHT_NAMES.old, highlights.old);
    CSS.highlights.set(HIGHLIGHT_NAMES.new, highlights.new);
  }
  const rows = new Map<string, Array<Element>>();
  for (const row of root.querySelectorAll(
    `[data-line-type="${ROW_TYPES.old}"][data-line], [data-line-type="${ROW_TYPES.new}"][data-line]`,
  )) {
    const key = `${row.getAttribute("data-line-type")}:${row.getAttribute("data-line")}`;
    rows.set(key, [...(rows.get(key) ?? []), row]);
  }
  const ranges: Array<Range> = [];
  const mark = (side: keyof typeof HIGHLIGHT_NAMES, line: ReviewSyntaxLine) => {
    // A line that changed since the tool read it is left as the patch shows it.
    const row = rows
      .get(`${ROW_TYPES[side]}:${line.line}`)
      ?.find((candidate) => rowText(candidate) === line.text);
    if (row === undefined) return;
    if (line.ranges.length === 0) {
      row.setAttribute("data-syntax-moved", "");
      return;
    }
    for (const { start, end } of line.ranges) {
      const range = textRange(row, start, end);
      if (range === null) continue;
      highlights?.[side].add(range);
      ranges.push(range);
    }
  };
  for (const line of overlay.old) mark("old", line);
  for (const line of overlay.new) mark("new", line);
  appliedRanges.set(fileContainer, ranges);
}

function SyntaxOverlayBadge({
  result,
}: {
  result: AsyncResult.AsyncResult<ReviewSyntaxOverlay, unknown> | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  if (result === undefined || result._tag === "Initial") return null;
  if (result._tag === "Failure") {
    const detail = thrownErrorMessage(Cause.squash(result.cause), m) ?? gt`Unknown error.`;
    return (
      <SharedTooltipTrigger
        label={gt`Syntax diff failed: ${{ detail }}`}
        render={<span className="inline-flex text-warning-foreground" />}
      >
        <TriangleAlertIcon className="size-3" />
      </SharedTooltipTrigger>
    );
  }
  const overlay = result.value;
  if (overlay._tag === "unsupported") return null;
  if (overlay._tag === "too-large") {
    return (
      <SharedTooltipTrigger
        label={gt`Too large for a syntax diff.`}
        render={<span className="inline-flex text-muted-foreground" />}
      >
        <InfoIcon className="size-3" />
      </SharedTooltipTrigger>
    );
  }
  if (overlay.label === null) return null;
  return (
    <Badge variant="secondary" size="sm">
      {overlay.label === "whitespace-only"
        ? gt`Whitespace only`
        : overlay.label === "comment-only"
          ? gt`Comments only`
          : gt`Moved only`}
    </Badge>
  );
}
