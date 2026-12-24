import type { TeamsChat } from "@t3tools/contracts/teams";

import { foldSearchQuery } from "./paletteSearch.ts";

/** Whether a text holds every word of `query`. */
export const teamsWordsIn = (query: string) => {
  const words = foldSearchQuery(query).split(/\s+/).filter(Boolean);
  return (text: string) => {
    const folded = foldSearchQuery(text);
    return words.every((word) => folded.includes(word));
  };
};

/** Chats whose name, members or their emails hold every word of `query`, one-on-one chats with a match first. */
export function searchTeamsChats(
  chats: ReadonlyArray<TeamsChat>,
  query: string,
): ReadonlyArray<TeamsChat> {
  if (query.trim() === "") return chats;
  const holdsQuery = teamsWordsIn(query);
  const matches = chats.filter(({ name, members }) =>
    holdsQuery([name, ...members.flatMap((member) => [member.name, member.email ?? ""])].join(" ")),
  );
  // A name also matches every group that person is in, and those are often newer.
  return [
    ...matches.filter(({ type }) => type === "oneOnOne"),
    ...matches.filter(({ type }) => type !== "oneOnOne"),
  ];
}

/** Opens the chat in Teams, and names it to an agent. */
export const teamsChatUrl = (chatId: string) => `https://teams.microsoft.com/l/chat/${chatId}/0`;

/** Whether a message tags the chat, as the composer's `@` picker does. */
export const tagsTeamsChat = (text: string, chatId: string) =>
  text.includes(`](${teamsChatUrl(chatId)})`);

export const isTeamsChatUrl = (url: string) =>
  /^https:\/\/teams\.microsoft\.com\/l\/chat\/[^/?#]+\/0$/.test(url);
