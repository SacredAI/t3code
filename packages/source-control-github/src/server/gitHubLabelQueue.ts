import * as Cache from "effect/Cache";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as GraphQLClient from "effect/graphql/GraphQLClient";

import * as GitHubGraphQlClient from "./gitHubGraphQlClient.ts";
import * as GitHubRequestPolicy from "./GitHubRequestPolicy.ts";
import { toCanTriage, toCheckStatus } from "./gitHubPullRequestJson.ts";

import type { LabelQueue, LabelQueueCheck, LabelQueueEntry } from "@t3tools/contracts/labelQueue";
import {
  isQueueLabel,
  queueFilter,
  queueRepository,
  queueState,
  queueTarget,
  queueTurn,
  type QueueEvent,
  type QueueEntry,
} from "@t3tools/shared/endlaQueue";
import {
  LabelQueueGraphQLGroup,
  type QueueEvents,
  type LabelQueue as QueueQuery,
  type LabelQueueFront,
  type PullRequestPullRequest,
  type StatusCheckRollupContextConnection,
} from "./labelQueue.graphql.ts";

function eventsOf(pr: QueueEvents): QueueEvent[] {
  return (pr.timelineItems.nodes ?? []).flatMap((event) =>
    event && "label" in event
      ? [
          {
            label: event.label.name,
            added: event.__typename === "LabeledEvent",
            at: event.createdAt,
          },
        ]
      : [],
  );
}

function requiredChecks(
  pr: PullRequestPullRequest,
  runs: NonNullable<StatusCheckRollupContextConnection["nodes"]>,
  cutoff: string,
) {
  const base = pr.baseRef;
  if (!base?.rules?.nodes || base.rules.pageInfo.hasNextPage) return null;
  const names = new Set(
    base.refUpdateRule?.requiredStatusCheckContexts?.filter((name) => name !== null),
  );
  for (const rule of base.rules.nodes) {
    if (!rule) return null;
    const params = rule.parameters;
    if (params && "requiredStatusChecks" in params) {
      for (const check of params.requiredStatusChecks) names.add(check.context);
    }
  }
  const latest = new Map<string, LabelQueueCheck & { running: boolean }>();
  for (const run of runs) {
    if (!run || !("isRequired" in run)) return null;
    if (!run.isRequired) continue;
    const name = "context" in run ? run.context : run.name;
    const startedAt = "context" in run ? run.createdAt : run.startedAt;
    if ((latest.get(name)?.startedAt ?? "") > (startedAt ?? "")) continue;
    names.add(name);
    latest.set(name, {
      name,
      startedAt,
      status: toCheckStatus(run),
      running: "status" in run && run.status === "IN_PROGRESS",
    });
  }
  return Array.from(names, (name): LabelQueueCheck => {
    const check = latest.get(name);
    // A previous turn's red run can still be the newest while the next one is being dispatched.
    if (!check || (check.status === "failure" && (check.startedAt ?? "") < cutoff)) {
      return { name, status: "pending", startedAt: null };
    }
    return { name, status: check.status, startedAt: check.running ? check.startedAt : null };
  });
}

export const make = Effect.gen(function* () {
  const client = yield* GraphQLClient.make(
    LabelQueueGraphQLGroup.middleware(GitHubGraphQlClient.GitHubGraphQlAuth),
  ).pipe(Effect.provide(GitHubGraphQlClient.layer));
  const readFront = Effect.fn("GitHubLabelQueue.front")(function* (front: QueueEntry) {
    const { number } = front;
    const events: QueueEvent[] = [];
    const runs: Array<NonNullable<StatusCheckRollupContextConnection["nodes"]>[number]> = [];
    let before: string | null = null;
    let after: string | null = null;
    let head: string | undefined;
    for (;;) {
      const result: LabelQueueFront.Result = yield* client.LabelQueueFront({
        ...queueRepository,
        number,
        before,
        after,
      });
      const pr = result.repository?.pullRequest;
      if (
        !pr ||
        pr.state !== "OPEN" ||
        !pr.labels?.nodes ||
        pr.labels.nodes.includes(null) ||
        (head && head !== pr.headRefOid)
      )
        return null;
      const labels = pr.labels.nodes.flatMap((label) => (label ? [label.name] : []));
      const current = queueState([{ ...front, labels }]).front;
      if (!current || current.handoff !== front.handoff) return null;
      const contexts = pr.commits.nodes?.[0]?.commit.statusCheckRollup?.contexts;
      const readEvents = !head || before !== null;
      const readRuns = !head || after !== null;
      if (readEvents) events.unshift(...eventsOf(pr));
      if (readRuns) runs.push(...(contexts?.nodes ?? []));
      head = pr.headRefOid;
      const { since, eligibleSince } = queueTurn(events);
      const timeline = pr.timelineItems.pageInfo;
      if (readEvents && !since && timeline.hasPreviousPage) {
        if (!timeline.startCursor || timeline.startCursor === before) return null;
        before = timeline.startCursor;
      } else before = null;
      if (readRuns && contexts?.pageInfo.hasNextPage) {
        if (!contexts.pageInfo.endCursor || contexts.pageInfo.endCursor === after) return null;
        after = contexts.pageInfo.endCursor;
      } else after = null;
      if (!before && !after) {
        return {
          number,
          since,
          checks:
            current.handoff || !eligibleSince ? null : requiredChecks(pr, runs, eligibleSince),
        };
      }
    }
  });

  const read = Effect.fn("GitHubLabelQueue.read")(function* () {
    const observedAt = yield* Clock.currentTimeMillis;
    const entries: LabelQueueEntry[] = [];
    let lastChange: string | null = null;
    let incomplete = false;
    let canLabel = false;
    let labels: string[] | null = queueFilter;
    let after: string | null = null;
    do {
      const result: QueueQuery.Result = yield* client.LabelQueue({
        ...queueRepository,
        labels,
        after,
      });
      const repository = result.repository;
      if (!repository)
        return yield* new GitHubRequestPolicy.GitHubApiNotFoundError({
          host: queueTarget.host,
          operation: "labelQueue",
        });
      canLabel = toCanTriage(repository.viewerPermission);
      const catalog = repository.labels;
      // A place can outgrow the filter. Only then pay for an unfiltered scan of open PRs.
      if (
        labels &&
        (!catalog?.nodes ||
          catalog.pageInfo.hasNextPage ||
          catalog.nodes.some(
            (label) => !label || (isQueueLabel(label.name) && !queueFilter.includes(label.name)),
          ))
      ) {
        labels = null;
        entries.length = 0;
        after = null;
        continue;
      }
      const { nodes, pageInfo } = repository.pullRequests;
      if (!nodes) incomplete = true;
      for (const pr of nodes ?? []) {
        if (
          !pr?.labels?.nodes ||
          pr.labels.pageInfo.hasNextPage ||
          pr.labels.nodes.includes(null)
        ) {
          incomplete = true;
          continue;
        }
        const names = pr.labels.nodes.flatMap((label) => (label ? [label.name] : []));
        if (!names.some(isQueueLabel)) continue;
        entries.push({
          number: pr.number,
          title: pr.title,
          base: pr.baseRefName,
          autoMerge: pr.autoMergeRequest !== null,
          labels: names,
        });
      }
      for (const pr of [...(nodes ?? []), ...(repository.recent.nodes ?? [])]) {
        if (!pr) continue;
        for (const event of eventsOf(pr)) {
          if (isQueueLabel(event.label) && (!lastChange || event.at > lastChange))
            lastChange = event.at;
        }
      }
      if (!pageInfo.hasNextPage) break;
      if (!pageInfo.endCursor || after === pageInfo.endCursor) {
        incomplete = true;
        break;
      }
      after = pageInfo.endCursor;
    } while (true);
    const { front } = queueState(entries);
    const detail = front && !incomplete ? yield* readFront(front) : null;
    return {
      observedAt,
      entries,
      lastChange,
      canLabel,
      incomplete: incomplete || (!!front && !detail),
      front: detail,
    } satisfies LabelQueue;
  });

  const cache = yield* Cache.makeWith((_account: string) => read(), {
    capacity: 8,
    requireServicesAt: "lookup",
    timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.seconds(45) : Duration.zero),
  });
  return {
    forget: Cache.invalidateAll(cache),
    get: Effect.fn("GitHubLabelQueue.get")(function* (after?: number) {
      const account = GitHubGraphQlClient.batchKey(
        yield* Effect.context<GitHubGraphQlClient.GitHubGraphQlTarget>(),
      );
      if (after !== undefined)
        yield* Cache.invalidateWhen(cache, account, (snapshot) => snapshot.observedAt <= after);
      return yield* Cache.get(cache, account);
    }),
  };
});
