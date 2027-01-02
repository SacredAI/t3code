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
import { useGT, useMessages } from "gt-react-native";
import { Fragment, useState } from "react";

import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { useDebouncedValue } from "../../../state/queries";
import { useEnvironmentQuery } from "../../../state/query";
import { teamsEnvironment } from "../../../state/teams";
import { SettingsSection } from "./SettingsSection";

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
  const gt = useGT();
  const m = useMessages();
  const [adding, setAdding] = useState(false);
  const { disabled, onChange } = props;
  return (
    <SettingsSection
      separated
      title={m(TEAMS_REVIEW_CHATS_TITLE)}
      footer={m(TEAMS_REVIEW_CHATS_DESCRIPTION)}
    >
      {chats.map((chat) => {
        const { id, name, note } = chat;
        const reach = teamsReviewChatReach(chat, m);
        const forAll = teamsReviewChatForAll(chat);
        return (
          // A note saved elsewhere replaces the one shown here.
          <Fragment key={`${id} ${note}`}>
            <NoteRow
              name={name}
              note={note}
              disabled={disabled}
              onSave={(next) => onChange({ [id]: { name, note: next } })}
              onRemove={() => onChange({ [id]: null })}
            />
            {reach === null ? null : (
              <ListActionRow
                label={forAll === null ? reach : gt`Add to all machines`}
                {...(forAll === null ? {} : { description: reach })}
                disabled={disabled || forAll === null}
                onPress={() => {
                  if (forAll !== null) onChange(forAll);
                }}
              />
            )}
          </Fragment>
        );
      })}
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
        <ListActionRow
          icon="plus"
          label={gt`Add a chat`}
          disabled={disabled}
          onPress={() => setAdding(true)}
        />
      )}
    </SettingsSection>
  );
}

function NoteRow(props: {
  readonly name: string;
  readonly note: string | null;
  readonly disabled: boolean;
  readonly onSave: (note: string) => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { name, note } = props;
  const [text, setText] = useState(note ?? "");
  return (
    <ListInputRow
      label={name}
      accessibilityLabel={gt`What messages to ${{ name }} can be about`}
      placeholder={teamsReviewNotePlaceholder(note, m)}
      value={text}
      onChangeText={(next) => setText(next.slice(0, TEAMS_NOTE_MAX_LENGTH))}
      disabled={props.disabled}
      returnKeyType="done"
      onEndEditing={() => {
        if (text.trim() !== (note ?? "")) props.onSave(text);
      }}
      remove={{ label: gt`Remove ${{ name }}`, onPress: props.onRemove }}
    />
  );
}

function AddChat({
  environmentId,
  chats,
  onChange,
}: TeamsReviewChatsProps & { readonly chats: ReadonlyArray<TeamsReviewChat> }) {
  const gt = useGT();
  const m = useMessages();
  const [query, setQuery] = useState("");
  const settledQuery = useDebouncedValue(query.trim().slice(0, 200), 200);
  const found = useEnvironmentQuery(
    teamsEnvironment.chats({ environmentId, input: { query: settledQuery } }),
  );
  const choices = teamsReviewChatChoices(found.data?.chats ?? [], chats, m);
  return (
    <>
      <ListInputRow
        autoFocus
        keyboard="verbatim"
        accessibilityLabel={gt`Search people and chats`}
        placeholder={gt`Search people and chats`}
        value={query}
        onChangeText={setQuery}
      />
      {choices.length === 0 ? (
        <ListActionRow
          label={found.error ?? (found.isPending ? gt`Loading chats…` : gt`No chats to add`)}
          disabled
          onPress={() => undefined}
        />
      ) : (
        choices
          .slice(0, 6)
          .map(({ id, name, label }) => (
            <ListActionRow
              key={id}
              icon="plus"
              label={label}
              onPress={() => onChange({ [id]: { name, note: "" } })}
            />
          ))
      )}
    </>
  );
}
