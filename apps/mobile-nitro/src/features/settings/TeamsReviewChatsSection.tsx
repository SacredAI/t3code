import { useAtomValue } from "@effect/atom-react";
import {
  TEAMS_REVIEW_CHATS_DESCRIPTION,
  TEAMS_REVIEW_CHATS_MIXED,
  TEAMS_REVIEW_CHATS_TITLE,
  TEAMS_REVIEW_NOTE_PLACEHOLDER,
  teamsReviewChatChoices,
  type TeamsReviewChatChange,
} from "@t3tools/client-runtime/teams-settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  TEAMS_NOTE_MAX_LENGTH,
  type TeamsChatWithoutReview,
  type TeamsSettings,
} from "@t3tools/contracts/teams";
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
  /** Null when the machines in scope have different lists. */
  readonly chats: TeamsSettings["chatsWithoutReview"] | null;
}) {
  const m = useMessages();
  const [adding, setAdding] = useState(false);
  const { disabled, onChange } = props;

  const edit = async (id: string, { name, note }: TeamsChatWithoutReview) => {
    const action = await chooseOption(name, [
      { title: m(msg("Change note")), selected: false },
      { title: m(msg("Remove")), selected: false },
    ]);
    if (action === 1) return onChange({ [id]: null });
    if (action !== 0) return;
    const next = await prompt({
      title: m(msg`What messages to ${{ name }} can be about`),
      placeholder: m(TEAMS_REVIEW_NOTE_PLACEHOLDER),
      initialValue: note,
      confirmText: m(msg("Save")),
    });
    if (next === undefined) return;
    onChange({ [id]: { name, note: next.slice(0, TEAMS_NOTE_MAX_LENGTH) } });
  };
  return (
    <GroupedSection
      separated
      title={m(TEAMS_REVIEW_CHATS_TITLE)}
      footer={m(chats === null ? TEAMS_REVIEW_CHATS_MIXED : TEAMS_REVIEW_CHATS_DESCRIPTION)}
    >
      {Object.entries(chats ?? {}).map(([id, chat]) => (
        <GroupedRow
          key={id}
          title={chat.name}
          subtitle={chat.note || m(TEAMS_REVIEW_NOTE_PLACEHOLDER)}
          disabled={disabled}
          chevron
          onPress={() => void edit(id, chat)}
        />
      ))}
      {chats === null ? null : adding && !disabled ? (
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
}: TeamsReviewChatsProps & { readonly chats: TeamsSettings["chatsWithoutReview"] }) {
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
