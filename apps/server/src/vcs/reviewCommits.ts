import { REVIEW_BRANCH_COMMITS_PAGE_SIZE } from "@t3tools/contracts/review";

const MAX_BYTES_PER_PAGE = 128 * 1024;

export function reviewCommitPage(limit = REVIEW_BRANCH_COMMITS_PAGE_SIZE) {
  return {
    limit,
    maxOutputBytes: Math.ceil(limit / REVIEW_BRANCH_COMMITS_PAGE_SIZE) * MAX_BYTES_PER_PAGE,
  };
}

// Selection includes both endpoints. Git compares against the oldest commit's parent.
export function reviewCommitRange(newest: { sha: string; parent: string }, oldest = newest) {
  const isRange = oldest.sha !== newest.sha;
  return {
    isRange,
    kind: "commit" as const,
    id: isRange ? `${oldest.sha}..${newest.sha}` : newest.sha,
    title: isRange
      ? `Commits ${oldest.sha.slice(0, 7)}..${newest.sha.slice(0, 7)}`
      : `Commit ${newest.sha.slice(0, 7)}`,
    baseRef: oldest.parent,
    headRef: newest.sha,
  };
}
