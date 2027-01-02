import type { AgentBoardStatus } from "@t3tools/contracts/agentBoard";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { agentBoardView } from "./agentBoardStatus.ts";
import { mSource } from "gt-i18n";

const here = EnvironmentId.make("here");
const now = 1_800_000_000_000;
const session = (agent: string, environment?: string): AgentBoardStatus["sessions"][number] => ({
  agent,
  person: "riley",
  machine: "mini-01",
  title: "",
  thread:
    environment === undefined
      ? null
      : { environmentId: EnvironmentId.make(environment), threadId: ThreadId.make(agent) },
  seenAt: now,
});

describe("agentBoardView", () => {
  it("puts the user's threads first and opens only those this client can reach", () => {
    const { sections } = agentBoardView(
      {
        now,
        machines: [],
        reservations: [],
        questions: [],
        teammates: [],
        sessions: [
          session("teammate"),
          session("unreachable", "elsewhere"),
          session("mine", "here"),
        ],
      },
      [here],
      mSource,
    );
    expect(
      sections
        .find(({ id }) => id === "sessions")
        ?.rows.map(({ title, thread }) => [title, thread?.threadId ?? null]),
    ).toEqual([
      ["unreachable", null],
      ["mine", "mine"],
      ["teammate", null],
    ]);
  });
});
