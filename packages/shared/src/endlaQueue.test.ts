import { expect, it } from "vite-plus/test";
import { queueState, queueTurn } from "./endlaQueue.ts";

const pr = (number: number, ...labels: string[]) => ({
  number,
  title: "",
  base: "develop",
  autoMerge: false,
  labels,
});

it("keeps real positions through a move without appointing a disputed front", () => {
  const state = queueState([
    pr(8, "queue-101"),
    pr(6, "queue-10"),
    pr(5, "queue-2", "queue-1"),
    pr(4, "queue-1"),
  ]);
  expect(state.ordered.map((row) => [row.number, row.places])).toEqual([
    [4, [1]],
    [5, [1, 2]],
    [6, [10]],
    [8, [101]],
  ]);
  expect(state.front).toBeNull();
  expect(state.changing).toBe(true);
  expect(queueState([pr(5, "queue-2")]).front).toBeNull();
});

it("keeps requests ahead of stale reasons and preserves holds independently", () => {
  const state = queueState([
    pr(1, "queue-1", "merge", "merge-hold"),
    pr(2, "queue-2", "urgent", "queue", "merge-queue-denied"),
    pr(3, "queue", "merge-queue-failed", "merge-queue-failed-ci"),
    pr(4, "merge-hold", "merge-queue-denied", "merge-queue-denied-stack"),
    pr(5, "merge-hold", "backend-ci-failed"),
  ]);
  expect(state.front).toMatchObject({ number: 1, handoff: true });
  expect(state.ordered[1]).toMatchObject({ number: 2, request: "urgent" });
  expect(state.requests.map((row) => row.number)).toEqual([3]);
  expect(state.attention).toMatchObject([
    { number: 4, held: true, reasons: [{ failed: false, reason: "stack" }] },
  ]);
  expect(state.held.map((row) => row.number)).toEqual([5]);
});

it("starts a new clock after preemption and waits for merge to come back", () => {
  const events = [
    { label: "queue-1", added: true, at: "01" },
    { label: "queue-1", added: false, at: "02" },
    { label: "merge", added: false, at: "03" },
    { label: "queue-1", added: true, at: "04" },
  ];
  expect(queueTurn(events)).toEqual({ since: "04", eligibleSince: null });
  expect(queueTurn([...events, { label: "merge", added: true, at: "05" }])).toEqual({
    since: "04",
    eligibleSince: "05",
  });
});
