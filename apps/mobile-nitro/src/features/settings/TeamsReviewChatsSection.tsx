import { useAtomValue } from "@effect/atom-react";
import {
  TEAMS_REVIEW_CHATS_DESCRIPTION,
  TEAMS_REVIEW_CHATS_TITLE,
  teamsReviewChatChoices,
  teamsReviewChatForAll,
  teamsReviewChatReach,
  teamsReviewNotePlaceholder,
  type TeamsReviewChat,
  type TeamsReviewChatChange,
} from "@t3tools/client-runtime/teams-settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { TEAMS_NOTE_MAX_LENGTH } from "@t3tools/contracts/teams";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { formatQueryError } from "../../state/forge.ts";
import { teamsEnvironment } from "../../state/teams.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { chooseOption, prompt } from "../../ui/uikit.ts";
import { ActionRow, FieldRow } from "./controls.tsx";

interface TeamsReviewChatsProps {
  /** The machine that lists the chats to add. */
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly onChange: (change: TeamsReviewChatChange) => void;
}

/** The chats agents message without review, each with the note its messages must fit. */
export function TeamsReviewChatsSection({
  chats,
  ...props
}: TeamsReviewChatsProps & {
  readonly chats: ReadonlyArray<TeamsReviewChat>;
}) {
  const m = useMessages();
  const [adding, setAdding] = useState(false);
  const { disabled, onChange } = props;

  const edit = async (chat: TeamsReviewChat) => {
    const { id, name, note } = chat;
    const forAll = teamsReviewChatForAll(chat);
    const action = await chooseOption(name, [
      { title: m(msg("Change note")), selected: false },
      { title: m(msg("Remove")), selected: false },
      ...(forAll === null ? [] : [{ title: m(msg("Add to all machines")), selected: false }]),
    ]);
    if (action === 2 && forAll !== null) return onChange(forAll);
    if (action === 1) return onChange({ [id]: null });
    if (action !== 0) return;
    const next = await prompt({
      title: m(msg`What messages to ${{ name }} can be about`),
      placeholder: teamsReviewNotePlaceholder(note, m),
      initialValue: note ?? "",
      confirmText: m(msg("Save")),
    });
    // Saving the empty field of differing notes would allow any topic everywhere.
    if (next === undefined || (note === null && next.trim() === "")) return;
    onChange({ [id]: { name, note: next.slice(0, TEAMS_NOTE_MAX_LENGTH) } });
  };
  return (
    <GroupedSection
      separated
      title={m(TEAMS_REVIEW_CHATS_TITLE)}
      footer={m(TEAMS_REVIEW_CHATS_DESCRIPTION)}
    >
      {chats.map((chat) => (
        <GroupedRow
          key={chat.id}
          title={chat.name}
          subtitle={[
            chat.note || teamsReviewNotePlaceholder(chat.note, m),
            teamsReviewChatReach(chat, m),
          ]
            .filter(Boolean)
            .join(" · ")}
          disabled={disabled}
          chevron
          onPress={() => void edit(chat)}
        />
      ))}
      {adding && !disabled ? (
        <AddChat
          {...props}
          chats={chats}
          onChange={(next) => {
            setAdding(false);
            onChange(next);
          }}
        />
      ) : (
        <ActionRow
          icon="plus"
          title={m(msg("Add a chat"))}
          disabled={disabled}
          onPress={() => setAdding(true)}
        />
      )}
    </GroupedSection>
  );
}

function AddChat({
  environmentId,
  chats,
  onChange,
}: TeamsReviewChatsProps & { readonly chats: ReadonlyArray<TeamsReviewChat> }) {
  const m = useMessages();
  const [query, setQuery] = useState("");
  const [settledQuery, setSettledQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSettledQuery(query.trim().slice(0, 200)), 200);
    return () => clearTimeout(timer);
  }, [query]);
  const found = useAtomValue(
    teamsEnvironment.chats({ environmentId, input: { query: settledQuery } }),
  );
  const choices = teamsReviewChatChoices(
    AsyncResult.getOrElse(found, () => null)?.chats ?? [],
    chats,
    m,
  );
  return (
    <>
      <FieldRow
        autoFocus
        verbatim
        placeholder={m(msg("Search people and chats"))}
        defaultValue=""
        onChange={setQuery}
      />
      {choices.length === 0 ? (
        <GroupedRow
          disabled
          title={
            AsyncResult.isFailure(found)
              ? formatQueryError(found.cause)
              : AsyncResult.isSuccess(found)
                ? m(msg("No chats to add"))
                : m(msg("Loading chats…"))
          }
        />
      ) : (
        choices
          .slice(0, 6)
          .map(({ id, name, label }) => (
            <GroupedRow
              key={id}
              icon="plus"
              title={label}
              onPress={() => onChange({ [id]: { name, note: "" } })}
            />
          ))
      )}
    </>
  );
}
