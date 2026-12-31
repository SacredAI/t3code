import type { AgentBoardStatus } from "@t3tools/contracts/agentBoard";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { formatDuration } from "@t3tools/shared/usageLimitsCopy";
import { msg, part, plural, type M } from "gt-i18n";

import { formatRelativeElapsed } from "./relativeTime.ts";

/** Below this the board warns agents to clear up. */
const LOW_DISK_GB = 50;
/** Machines report every minute. */
const QUIET_AFTER_MS = 5 * 60_000;

type Agent = AgentBoardStatus["sessions"][number];

export interface AgentBoardMachine {
  readonly name: string;
  readonly cores: string;
  readonly free: string;
  readonly disk: string;
  readonly lowDisk: boolean;
  /** What is using it, or when it last reported. */
  readonly detail: string;
  readonly quiet: boolean;
  /** Shares of its cores, 0 to 1. */
  readonly busy: number;
  readonly reserved: number;
}

export interface AgentBoardRow {
  readonly key: string;
  readonly title: string;
  readonly detail: string;
  readonly aside: string | null;
  readonly own: boolean;
  /** The user's own thread behind the row, on an environment this client knows. */
  readonly thread: Agent["thread"];
}

export interface AgentBoardSection {
  readonly id: "questions" | "reservations" | "sessions";
  readonly title: string;
  readonly empty: string;
  readonly rows: ReadonlyArray<AgentBoardRow>;
}

export interface AgentBoardView {
  readonly machines: ReadonlyArray<AgentBoardMachine>;
  readonly sections: ReadonlyArray<AgentBoardSection>;
}

const share = (part: number, whole: number) =>
  whole <= 0 ? 0 : Math.min(1, Math.max(0, part / whole));
const joined = (parts: ReadonlyArray<string>) => parts.filter((part) => part !== "").join(" · ");

/** The board as every client shows it, with the user's own threads first. */
export function agentBoardView(
  status: AgentBoardStatus,
  known: ReadonlyArray<EnvironmentId>,
  m: M,
): AgentBoardView {
  const { now } = status;
  const holder = ({ person, thread }: Pick<Agent, "person" | "thread">) =>
    thread === null
      ? person
      : m(msg({ context: "the user, as the owner of an agent or a reservation" })`you`);
  const opening = (thread: Agent["thread"]) => ({
    own: thread !== null,
    thread: thread !== null && known.includes(thread.environmentId) ? thread : null,
  });
  const cores = (exact: number) => {
    const count = Math.round(exact * 10) / 10;
    return m(
      msg`${plural({ count }, { one: part`${{ count }} core`, other: part`${{ count }} cores` })}`,
    );
  };
  const ago = (at: number) => formatRelativeElapsed(Math.max(0, now - at), m).label;

  const machines = status.machines
    .map((machine) => {
      const quiet = now - machine.reportedAt > QUIET_AFTER_MS;
      const taken = Math.max(machine.coresBusy, machine.coresReserved);
      return {
        name: machine.name,
        cores: cores(machine.cores),
        free: m(
          msg({
            context: "processor cores nobody uses or reserved",
          })`${{ count: Math.max(0, Math.floor(machine.cores - taken)) }} free`,
        ),
        disk: m(msg`${{ size: Math.round(machine.diskFree) }} GB disk free`),
        lowDisk: machine.diskFree < LOW_DISK_GB,
        detail: quiet
          ? m(msg`Last reported ${{ time: ago(machine.reportedAt) }}`)
          : machine.busyWith,
        quiet,
        busy: share(machine.coresBusy, machine.cores),
        reserved: share(machine.coresReserved, machine.cores),
      };
    })
    .sort((a, b) => Number(a.quiet) - Number(b.quiet) || a.name.localeCompare(b.name));

  const questions = status.questions.map((question) => {
    const thread = question.to?.thread ?? null;
    return {
      key: `question:${question.id}`,
      title: question.subject,
      detail: joined([
        `${question.from.agent} (${holder(question.from)})`,
        thread !== null
          ? m(msg`for your thread ${{ name: question.to?.title || question.to?.agent }}`)
          : question.addressee === ""
            ? m(msg({ context: "whom a question on the agent board is for" })`for everyone`)
            : m(msg`for ${{ name: question.to?.title || question.addressee }}`),
        ago(question.askedAt),
      ]),
      aside: null,
      ...opening(thread),
    };
  });
  const reservations = status.reservations.map((lease) => ({
    key: `reservation:${lease.id}`,
    title: lease.reason || lease.resource,
    detail: joined([
      lease.cores > 0
        ? m(msg`${{ cores: cores(lease.cores) }} on ${{ machine: lease.resource }}`)
        : lease.resource,
      holder(lease),
      lease.title,
    ]),
    aside:
      lease.until === null
        ? m(msg({ context: "a reservation waiting for cores" })`Queued`)
        : m(msg`${{ time: formatDuration(lease.until - now, m) }} left`),
    ...opening(lease.thread),
  }));
  const sessions = status.sessions.map((session) => ({
    key: `session:${session.agent}@${session.machine}`,
    title: session.title || session.agent,
    detail: joined([holder(session), session.machine, ago(session.seenAt)]),
    aside: null,
    ...opening(session.thread),
  }));
  const ownFirst = (rows: ReadonlyArray<AgentBoardRow>) => [
    ...rows.filter(({ own }) => own),
    ...rows.filter(({ own }) => !own),
  ];
  return {
    machines,
    sections: [
      {
        id: "questions",
        title: m(msg("Waiting for an answer")),
        empty: m(msg("No open questions.")),
        rows: ownFirst(questions),
      },
      {
        id: "reservations",
        title: m(msg("Reservations")),
        empty: m(msg("Nothing is reserved.")),
        rows: ownFirst(reservations),
      },
      {
        id: "sessions",
        title: m(msg({ context: "agents active on the board in the last hour" })`Working now`),
        empty: m(msg("No agents in the last hour.")),
        rows: ownFirst(sessions),
      },
    ],
  };
}
