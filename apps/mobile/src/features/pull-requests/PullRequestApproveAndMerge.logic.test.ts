import { MERGE_CHOICES } from "@t3tools/client-runtime/pull-request-checklist";
import type { PullRequestComment, PullRequestCommit } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { approveAndMergeSteps } from "./PullRequestApproveAndMerge.logic";

const urgent = MERGE_CHOICES[2];
const pr = {
  viewer: "alex",
  reviewers: [],
  labels: [{ name: "queue", color: null }],
  autoMergeEnabled: false,
};
const approvedAt = (createdAt: string) => [
  {
    id: "1",
    kind: "review",
    author: { login: "alex" },
    reviewState: "APPROVED",
    createdAt,
  } as PullRequestComment,
];
const commits = [{ committedDate: "2026-12-15T00:00:00Z" } as PullRequestCommit];

describe("approveAndMergeSteps", () => {
  it("ticks the reviewer checklist, approves, arms auto-merge, then adds the missing labels", () => {
    expect(approveAndMergeSteps(pr, null, "## Reviewer\n- [ ] Read it", urgent)).toEqual([
      { kind: "description", body: "## Reviewer\n- [x] Read it" },
      { kind: "approve" },
      { kind: "auto-merge" },
      { kind: "labels", labels: ["urgent"] },
    ]);
  });

  it("approves again only when commits landed after the viewer's approval", () => {
    const steps = (createdAt: string) =>
      approveAndMergeSteps(
        { ...pr, autoMergeEnabled: true },
        { comments: approvedAt(createdAt), commits },
        "",
        MERGE_CHOICES[1],
      );
    expect(steps("2026-12-16T00:00:00Z")).toEqual([]);
    expect(steps("2026-12-14T00:00:00Z")).toEqual([{ kind: "approve" }]);
  });
});
