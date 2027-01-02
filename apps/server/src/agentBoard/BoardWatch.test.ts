import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";

import { type Arrivals, deliveriesFrom, lookAtBoard } from "./BoardWatch.ts";

const environmentId = EnvironmentId.make("env-1");
const link = (thread: string, environment = "env-1") =>
  `https://app.t3.codes/threads/${environment}/${encodeURIComponent(thread)}`;
type Post = Arrivals["posts"][number];
const post = (id: number, thread: string, over: Partial<Post> = {}): Post => ({
  id,
  agent: "claude-588edd3c",
  person: "riley@example.com",
  opens: "",
  asks: true,
  reply_to: null,
  subject: "Can I clear the old sweep output?",
  body: "",
  reaches: [{ opens: link(thread), directly: true }],
  ...over,
});

describe("BoardWatch", () => {
  it("wakes only this environment's threads, for posts written to them", () => {
    const reaches = [
      { opens: link("thread:task 1"), directly: true },
      { opens: link("topic-only"), directly: false },
      { opens: link("elsewhere", "env-2"), directly: true },
      { opens: "claude --resume 0b0e7c0e", directly: true },
      { opens: "", directly: true },
    ];
    assert.deepEqual(
      deliveriesFrom([post(1, "", { reaches })], environmentId).map(({ threadId }) => threadId),
      [ThreadId.make("thread:task 1")],
    );
  });

  it("trusts a sender only as far as the hub vouches for them", () => {
    const from = (over: Partial<Post>) =>
      deliveriesFrom([post(1, "a", over)], environmentId)[0]?.post.from;
    assert.include(from({ opens: link("b"), person: "" }), { standing: "own", person: null });
    assert.include(from({}), {
      standing: "teammate",
      person: "riley@example.com",
    });
    assert.include(from({ person: "" }), { standing: "unverified", person: null });
  });

  it.effect("holds a post while its thread is busy, and asks the hub again afterwards", () =>
    Effect.gen(function* () {
      const busy = new Set(["busy"]);
      const delivered: number[] = [];
      let unread = [post(10, "idle"), post(11, "busy"), post(12, "idle"), post(13, "other")];
      const look = (after: number) =>
        lookAtBoard({
          after,
          environmentId,
          // Two posts a page, as the hub sends its own in parts.
          read: (from) =>
            Effect.sync(() => {
              const left = unread.filter(({ id }) => id > from);
              const posts = left.slice(0, 2);
              return { posts, more: left.length > 2, upto: posts.at(-1)?.id ?? 13 };
            }),
          isBusy: (threadId) => Effect.sync(() => busy.has(threadId)),
          deliver: (delivery) =>
            Effect.sync(() => {
              delivered.push(delivery.post.id);
              // Waking a thread makes it busy for the next post.
              busy.add(delivery.threadId);
            }),
        });

      const first = yield* look(9);
      assert.deepEqual(delivered, [10, 13]);
      assert.deepEqual([...first.held].sort(), ["busy", "idle"]);
      assert.equal(first.upto, 10);

      // Both threads stop. The first was shown its post while it worked, so the hub drops it.
      busy.clear();
      unread = [post(12, "idle")];
      const second = yield* look(first.upto);
      assert.deepEqual(delivered, [10, 13, 12]);
      assert.deepEqual([second.upto, second.held.size], [12, 0]);
    }),
  );
});
