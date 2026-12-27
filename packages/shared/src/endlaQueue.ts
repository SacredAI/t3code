import type { LabelQueueEntry } from "@t3tools/contracts/labelQueue";

export const queueRepository = { owner: "madebyendla", name: "endla" };
export const queueTarget = {
  host: "github.com",
  repository: `${queueRepository.owner}/${queueRepository.name}`,
};

export function supportsLabelQueue(provider: string | undefined, canonicalKey: string | undefined) {
  return (
    provider === "github" &&
    canonicalKey?.toLowerCase() === `${queueTarget.host}/${queueTarget.repository}`
  );
}

export const queueActions = {
  queue: "queue",
  next: "urgent",
  preempt: "super-urgent",
} as const;

const position = /^queue-([1-9]\d*)$/;
const reason = /^merge-queue-(failed|denied)(?:-(.+))?$/;
const hold = "merge-hold";
export const queueFilter = [
  ...Object.values(queueActions),
  hold,
  "merge-queue-failed",
  "merge-queue-denied",
  ...["approval", "draft", "checklist", "rebase", "stack", "closed", "read-error"].map(
    (reason) => `merge-queue-denied-${reason}`,
  ),
  ...["ci", "conflicts", "rebase", "stalled", "timeout", "read-error"].map(
    (reason) => `merge-queue-failed-${reason}`,
  ),
  ...Array.from({ length: 64 }, (_, i) => `queue-${i + 1}`),
];

export function isQueueLabel(label: string) {
  return position.test(label) || reason.test(label) || queueFilter.includes(label);
}

function queueEntry(entry: LabelQueueEntry) {
  const { labels } = entry;
  const places = labels
    .flatMap((label) => {
      const match = position.exec(label);
      return match ? [Number(match[1])] : [];
    })
    .sort((a, b) => a - b);
  const request = [queueActions.preempt, queueActions.next, queueActions.queue].find((label) =>
    labels.includes(label),
  );
  const reasons = labels.flatMap((label) => {
    const match = reason.exec(label);
    return match ? [{ failed: match[1] === "failed", reason: match[2] ?? null }] : [];
  });
  const held = labels.includes(hold);
  return {
    ...entry,
    places,
    place: places[0] ?? null,
    request,
    held,
    handoff: held || !labels.includes("merge"),
    reasons: reasons.filter(
      (item) =>
        item.reason !== null ||
        !reasons.some((other) => other.failed === item.failed && other.reason !== null),
    ),
  };
}

export type QueueEntry = ReturnType<typeof queueEntry>;

export function queueState(entries: readonly LabelQueueEntry[]) {
  const ordered: (QueueEntry & { place: number })[] = [];
  const requests: QueueEntry[] = [];
  const attention: QueueEntry[] = [];
  const held: QueueEntry[] = [];
  for (const entry of entries) {
    const row = queueEntry(entry);
    if (row.place !== null) ordered.push({ ...row, place: row.place });
    else if (row.request) requests.push(row);
    else if (row.reasons.length) attention.push(row);
    else if (row.held) held.push(row);
  }
  ordered.sort((a, b) => a.place - b.place || a.number - b.number);
  // Workers add the new place before dropping the old one. Never guess who owns a contested turn.
  const first = ordered[0];
  const front =
    first?.place === 1 && first.places.length === 1 && ordered[1]?.place !== 1 ? first : null;
  const changing = ordered.some((row, index) => row.places.length !== 1 || row.place !== index + 1);
  return { ordered, front, changing, requests, attention, held };
}

export interface QueueEvent {
  readonly label: string;
  readonly added: boolean;
  readonly at: string;
}

export function queueTurn(events: readonly QueueEvent[]) {
  const place = events.findLast((event) => event.label === "queue-1");
  const merge = events.findLast((event) => event.label === "merge");
  const since = place?.added ? place.at : null;
  return {
    since,
    eligibleSince:
      since === null || merge?.added === false
        ? null
        : merge && merge.at > since
          ? merge.at
          : since,
  };
}
