import { assert, it } from "@effect/vitest";

import { boardStatusFrom } from "./boardStatus.ts";

const by = (agent: string, machine: string, opens = "") => ({
  agent,
  machine,
  opens,
  user: "alex",
  person: "alex@example.com",
  title: "",
});

it("finds the session a question is for, also after its thread moved to another provider", () => {
  const link = "https://app.t3.codes/threads/env-1/thread-1";
  const question = { ...by("claude-aaaaaaaa", "mini-01"), subject: "Free?", at: 900 };
  const { questions, teammates } = boardStatusFrom({
    now: 1000,
    machines: [],
    held: [],
    waiting: [],
    questions: [
      { ...question, id: 1, addressee: "claude-588edd3c@mini-02" },
      { ...question, id: 2, addressee: "claude-588edd3c@mini-03" },
      { ...question, id: 3, addressee: "mini-02" },
    ],
    sessions: [
      { ...by("codex-588edd3c", "mini-02", link), seen: 990 },
      { ...by("claude-aaaaaaaa", "mini-01"), person: "riley@example.com", seen: 10 },
    ],
  });
  assert.deepEqual(
    questions.map(({ to }) => to?.thread?.threadId ?? null),
    ["thread-1", null, null],
  );
  // Found even when idle, and never the user.
  assert.deepEqual(teammates, ["riley@example.com"]);
});
