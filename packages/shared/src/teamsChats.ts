import type { TeamsChat } from "@t3tools/contracts/teams";

import { foldSearchQuery } from "./paletteSearch.ts";

/** Chats whose name or members hold every word of `query`, one-on-one chats with a match first. */
export function searchTeamsChats(
  chats: ReadonlyArray<TeamsChat>,
  query: string,
): ReadonlyArray<TeamsChat> {
  const words = foldSearchQuery(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return chats;
  const matches = chats.filter(({ name, members }) => {
    const text = foldSearchQuery([name, ...members].join(" "));
    return words.every((word) => text.includes(word));
  });
  // A name also matches every group that person is in, and those are often newer.
  return [
    ...matches.filter(({ type }) => type === "oneOnOne"),
    ...matches.filter(({ type }) => type !== "oneOnOne"),
  ];
}

/** Opens the chat in Teams, and names it to an agent. */
export const teamsChatUrl = (chatId: string) => `https://teams.microsoft.com/l/chat/${chatId}/0`;

export const isTeamsChatUrl = (url: string) =>
  /^https:\/\/teams\.microsoft\.com\/l\/chat\/[^/?#]+\/0$/.test(url);
