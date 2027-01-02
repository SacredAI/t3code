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
import { T, useGT, useMessages } from "gt-react";
import { PlusIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { useDebouncedValue } from "~/state/queries";
import { useEnvironmentQuery } from "~/state/query";
import { teamsEnvironment } from "~/state/teams";
import { Button } from "../ui/button";
import {
  Combobox,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { DraftInput } from "../ui/draft-input";
import { SettingsRow, useSettingsControlLock } from "./settingsLayout";

const LOCK = {
  serverScoped: true,
  managedPaths: ["teams.sendWithoutReview", "teams.chatsWithoutReview"],
} as const;

interface TeamsReviewChatsProps {
  /** The machine that lists the chats to add. */
  readonly environmentId: EnvironmentId;
  readonly disabled: boolean;
  readonly onChange: (change: TeamsReviewChatChange) => void;
}

/** The chats agents message without review, each with the note its messages must fit. */
export function TeamsReviewChatsRow({
  chats,
  ...props
}: TeamsReviewChatsProps & {
  readonly chats: ReadonlyArray<TeamsReviewChat>;
}) {
  const gt = useGT();
  const m = useMessages();
  const { onChange } = props;
  // The row locks only its control, not the list under it.
  const { reason } = useSettingsControlLock(LOCK);
  const disabled = props.disabled || reason !== undefined;
  return (
    <SettingsRow
      title={m(TEAMS_REVIEW_CHATS_TITLE)}
      description={m(TEAMS_REVIEW_CHATS_DESCRIPTION)}
      {...LOCK}
      control={<AddChat {...props} chats={chats} />}
    >
      {chats.length === 0 ? null : (
        <div className="mt-3 max-w-2xl space-y-2 pb-3.5">
          {chats.map((chat) => {
            const { id, name, note } = chat;
            const reach = teamsReviewChatReach(chat, m);
            const forAll = teamsReviewChatForAll(chat);
            return (
              <div key={id}>
                <div className="flex min-w-0 items-center gap-2">
                  <span className="w-2/5 shrink-0 truncate text-sm">{name}</span>
                  <DraftInput
                    size="sm"
                    maxLength={TEAMS_NOTE_MAX_LENGTH}
                    value={note ?? ""}
                    placeholder={teamsReviewNotePlaceholder(note, m)}
                    disabled={disabled}
                    aria-label={gt`What messages to ${{ name }} can be about`}
                    onCommit={(next) => onChange({ [id]: { name, note: next } })}
                  />
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost-destructive"
                    disabled={disabled}
                    onClick={() => onChange({ [id]: null })}
                    aria-label={gt`Remove ${{ name }}`}
                  >
                    <XIcon className="size-3.5" />
                  </Button>
                </div>
                {reach === null ? null : (
                  <div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                    <span className="min-w-0 truncate">{reach}</span>
                    {forAll === null ? null : (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() => onChange(forAll)}
                      >
                        <T>Add to all machines</T>
                      </Button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </SettingsRow>
  );
}

function AddChat({
  environmentId,
  chats,
  disabled,
  onChange,
}: TeamsReviewChatsProps & { readonly chats: ReadonlyArray<TeamsReviewChat> }) {
  const gt = useGT();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const settledQuery = useDebouncedValue(query.trim(), 180);
  const found = useEnvironmentQuery(
    open ? teamsEnvironment.chats({ environmentId, input: { query: settledQuery } }) : null,
  );
  const choices = teamsReviewChatChoices(found.data?.chats ?? [], chats, m);
  const keys = choices.map(({ id }) => id);
  return (
    <Combobox
      items={keys}
      filteredItems={keys}
      filter={null}
      autoHighlight
      value={null}
      onValueChange={(id) => {
        const choice = choices.find((entry) => entry.id === id);
        if (choice !== undefined) onChange({ [choice.id]: { name: choice.name, note: "" } });
      }}
      open={open}
      onOpenChange={setOpen}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) setQuery("");
      }}
    >
      <ComboboxTrigger
        disabled={disabled}
        render={
          <Button size="sm" variant="outline">
            <PlusIcon />
            <T>Add a chat</T>
          </Button>
        }
      />
      <ComboboxPopup align="end" side="bottom" className="w-80">
        <ComboboxSearchInput
          placeholder={gt`Search people and chats`}
          maxLength={200}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          pending={found.isPending}
        />
        <ComboboxList scrollAreaClassName="max-h-72">
          {choices.length === 0 ? (
            <p className="p-2 text-xs text-muted-foreground">
              {found.error ?? (found.isPending ? gt`Loading chats…` : gt`No chats to add`)}
            </p>
          ) : (
            choices.map(({ id, label }, index) => (
              <ComboboxItem key={id} hideIndicator index={index} value={id}>
                <span className="truncate">{label}</span>
              </ComboboxItem>
            ))
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}
