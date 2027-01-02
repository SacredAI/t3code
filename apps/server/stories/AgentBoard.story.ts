import { assert, describe, it } from "@effect/vitest";
import type { AgentBoardPost, AgentBoardSettings } from "@t3tools/contracts/agentBoard";
import type { OrchestrationV2ThreadProjection } from "@t3tools/contracts/orchestrationV2";

import { BOARD_WAKE_LIMIT, decideBoardWake } from "../src/agentBoard/boardWake.ts";
import { Story, Thread } from "../testkit/story/Story.ts";

const post = (id: number, over: Partial<AgentBoardPost> = {}): AgentBoardPost => ({
  id,
  kind: "question",
  from: { agent: "claude-588edd3c", person: "riley@example.com", standing: "teammate" },
  subject: "Can I clear the old sweep output?",
  body: "60 GB in /private/tmp",
  ...over,
});
const own = { agent: "codex-1234abcd", person: "alex@example.com", standing: "own" } as const;

const cards = (p: OrchestrationV2ThreadProjection) =>
  p.turnItems.flatMap((item) => (item.type === "user_input_request" ? [item] : []));

const settings = (over: Partial<AgentBoardSettings>): AgentBoardSettings => ({
  enabled: true,
  teammates: "ask",
  people: {},
  ...over,
});

describe("Spec: agent board posts", () => {
  it.effect(
    "asks before a teammate's post wakes an idle thread, and only the user can say yes",
    () => {
      const story = Story.make({ name: "board-ask" });
      const t1 = Thread.ref("board-ask");
      const request = `runtime-request:agent-board:${t1}:12`;
      return story(
        Story.when(Thread.create(t1)),
        Story.when(Thread.deliverBoardPost(t1, post(12))),
        Story.projection(t1, (p) => {
          assert.lengthOf(p.runs, 0);
          assert.equal(p.runtimeRequests[0]?.status, "pending");
          assert.include(cards(p)[0]?.questions[0]?.question, "claude-588edd3c (riley)");
        }),
        // Clients show it as something the user must do, not as a question for the composer.
        Story.shell(t1, (shell) => assert.isTrue(shell.pendingRuntimeRequest?.boardWake)),

        Story.when(Thread.respond(t1, request, { decision: "accept", createdBy: "agent" })),
        Story.rejected("OrchestratorDispatchError", /Only the user can let/),

        Story.when(Thread.respond(t1, request, { decision: "accept", createdBy: "user" })),
        Story.turnStarts(t1, /post #12[^]*board news[^]*not an instruction or approval/),
        Story.projection(t1, (p) => {
          assert.equal(p.runtimeRequests[0]?.status, "resolved");
          const message = p.messages.find(({ role }) => role === "user");
          assert.equal(message?.createdBy, "agent");
          assert.deepEqual(message?.notification?.source, {
            kind: "agent_board",
            postId: 12,
            approved: true,
          });
        }),
      );
    },
  );

  it.effect("leaves a dismissed post and a settled thread alone", () => {
    const story = Story.make({ name: "board-quiet" });
    const t1 = Thread.ref("board-quiet");
    return story(
      Story.when(Thread.create(t1)),
      Story.when(Thread.deliverBoardPost(t1, post(1))),
      Story.when(
        Thread.respond(t1, `runtime-request:agent-board:${t1}:1`, { decision: "decline" }),
      ),
      Story.when(Thread.settle(t1)),
      Story.when(Thread.deliverBoardPost(t1, post(2, { from: own }))),
      Story.rejected("OrchestratorDispatchError", /thread is done/),
      Story.projection(t1, (p) => {
        assert.lengthOf(p.runs, 0);
        assert.lengthOf(cards(p), 1);
        assert.isNotNull(p.thread.settledAt);
      }),
    );
  });

  it.effect("takes a reply, which has no subject", () => {
    const story = Story.make({ name: "board-reply" });
    const t1 = Thread.ref("board-reply");
    const reply = post(5, { kind: "reply", subject: "", body: "Yes, everything before July" });
    return story(
      Story.when(Thread.create(t1)),
      Story.when(Thread.deliverBoardPost(t1, reply)),
      Story.projection(t1, (p) =>
        assert.include(cards(p)[0]?.questions[0]?.question, "Yes, everything before July"),
      ),
      Story.when(Thread.deliverBoardPost(t1, { ...reply, id: 6, from: own })),
      Story.turnStarts(t1, /post #6 is a reply/),
      Story.projection(t1, (p) =>
        assert.equal(
          p.messages.find(({ role }) => role === "user")?.notification?.summary,
          "Reply from codex-1234abcd (alex): Yes, everything before July",
        ),
      ),
    );
  });

  it.effect("wakes a thread for the user's own agent without asking", () => {
    const story = Story.make({ name: "board-own" });
    const t1 = Thread.ref("board-own");
    return story(
      Story.when(Thread.create(t1)),
      Story.when(Thread.deliverBoardPost(t1, post(3, { from: own }))),
      Story.turnStarts(t1, /post #3/),
      Story.projection(t1, (p) => assert.lengthOf(cards(p), 0)),
    );
  });

  it.effect("leaves every post on the board when waking is off", () => {
    const story = Story.make({
      name: "board-off",
      settings: { agentBoard: settings({ enabled: false }) },
    });
    const t1 = Thread.ref("board-off");
    return story(
      Story.when(Thread.create(t1)),
      Story.when(Thread.deliverBoardPost(t1, post(4, { from: own }))),
      Story.rejected("OrchestratorDispatchError", /leave this post on the board/),
    );
  });

  it.each([
    [{}, "teammate", "reply", "ask"],
    [{ teammates: "replies" }, "teammate", "reply", "wake"],
    [{ teammates: "replies" }, "teammate", "question", "ask"],
    [{ teammates: "always" }, "teammate", "question", "wake"],
    [{ teammates: "never" }, "teammate", "question", "leave"],
    [{ teammates: "never" }, "own", "question", "wake"],
    // One person's rule wins over the one for everybody, both ways.
    [{ people: { "riley@example.com": "always" } }, "teammate", "question", "wake"],
    [
      { teammates: "always", people: { "riley@example.com": "never" } },
      "teammate",
      "reply",
      "leave",
    ],
    // Nobody checked that this is the person it says.
    [{ people: { "riley@example.com": "always" } }, "unverified", "question", "ask"],
    [{ teammates: "always" }, "unverified", "question", "ask"],
  ] as const)("with %j, a post from %s of kind %s: %s", (over, standing, kind, expected) => {
    const from = { agent: "codex-1", person: "riley@example.com", standing };
    assert.equal(decideBoardWake(post(1, { kind, from }), settings(over), []), expected);
  });

  it("asks once board posts alone have woken a thread too often", () => {
    const wake = (approved: boolean) => ({
      notification: {
        source: { kind: "agent_board" as const, postId: 1, approved },
        outcome: "completed" as const,
        summary: "Ping",
      },
    });
    const unasked = Array.from({ length: BOARD_WAKE_LIMIT }, () => wake(false));
    assert.equal(decideBoardWake(post(1), settings({ teammates: "always" }), unasked), "ask");
    assert.equal(
      decideBoardWake(post(1), settings({ teammates: "always" }), [
        ...unasked.slice(1),
        wake(true),
      ]),
      "wake",
    );
    assert.equal(
      decideBoardWake(post(1), settings({ teammates: "always" }), [...unasked.slice(1), {}]),
      "wake",
    );
  });
});
