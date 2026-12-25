import type { OrchestrationV2UserInputQuestion } from "@t3tools/contracts/orchestrationV2";
import type { TeamsAlert } from "@t3tools/contracts/teams";
import {
  buildPendingUserInputAnswers,
  type PendingUserInputAnswer,
} from "@t3tools/shared/pendingUserInput";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

// Teams refuses a message over about 28 KB, and the workflow writes the card out again.
const MAX_CARD_BYTES = 20_000;

const choiceId = (index: number) => `choice${index}`;
const textId = (index: number) => `text${index}`;

const card = (body: ReadonlyArray<object>, rest: object = {}) => ({
  type: "AdaptiveCard",
  $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
  version: "1.4",
  msteams: { width: "Full" },
  body,
  ...rest,
});

const textBlock = (text: string, style: object = {}) => ({
  type: "TextBlock",
  // A text block joins lines that only a single newline parts.
  text: text.replace(/\n+/g, "\n\n"),
  wrap: true,
  ...style,
});

const questionInputs = (question: OrchestrationV2UserInputQuestion, index: number) => [
  textBlock(question.question, { spacing: "Medium" }),
  ...(question.options.length === 0
    ? []
    : [
        {
          type: "Input.ChoiceSet",
          id: choiceId(index),
          style: "expanded",
          wrap: true,
          isMultiSelect: question.multiSelect === true,
          choices: question.options.map(({ label, description }, option) => ({
            title: description && description !== label ? `${label}: ${description}` : label,
            value: String(option),
          })),
        },
      ]),
  ...(question.allowCustomAnswer === false
    ? []
    : [
        {
          type: "Input.Text",
          id: textId(index),
          isMultiline: true,
          placeholder: question.options.length === 0 ? "Your answer" : "Something else",
          ...(question.initialAnswer === undefined ? {} : { value: question.initialAnswer }),
        },
      ]),
];

const alertCard = ({ id, title, message, questions, threadUrl }: TeamsAlert) => {
  const actions = [
    ...(questions.length === 0
      ? []
      : [{ type: "Action.Submit", title: "Send", data: { alertId: id } }]),
    ...(threadUrl === undefined
      ? []
      : [{ type: "Action.OpenUrl", title: "Open thread", url: threadUrl }]),
  ];
  return card(
    [
      textBlock(title, { id, size: "Large", weight: "Bolder" }),
      ...(message === "" ? [] : [textBlock(message)]),
      ...questions.flatMap(questionInputs),
    ],
    {
      fallbackText: title,
      ...(actions.length === 0 ? {} : { actions }),
    },
  );
};

/**
 * What the alerts workflow takes. It messages `recipient` the `card`, and waits. Once they press
 * Send it puts `answered` in the card's place, and posts `receipt` with the inputs as JSON in its
 * `fallbackText`, which nobody sees and T3 Code reads.
 */
export function alertRequest(alert: TeamsAlert, recipient: string) {
  const full = alertCard(alert);
  const fits = new TextEncoder().encode(JSON.stringify(full)).length <= MAX_CARD_BYTES;
  return {
    recipient,
    card: fits
      ? full
      : alertCard({
          ...alert,
          message: "It is too long for Teams. Open the thread to read it.",
          questions: [],
        }),
    answered: `Answered: ${alert.title}`,
    receipt: card([textBlock("Sent to T3 Code.", { isSubtle: true })]),
  };
}

const decodeReceipt = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      fallbackText: Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  ),
);

/** The alert a workflow's card is the receipt for, and what the user filled in there. */
export function receiptAnswer(cardJson: string) {
  const raw = Option.getOrUndefined(decodeReceipt(cardJson))?.fallbackText;
  if (raw === undefined || typeof raw.alertId !== "string") return undefined;
  const inputs = Object.fromEntries(
    Object.entries(raw).flatMap(([key, value]) =>
      typeof value === "string" ? [[key, value]] : [],
    ),
  );
  return { alertId: raw.alertId, inputs };
}

/** The answers in an alert's inputs, keyed by question id, or null while a question needs one. */
export function alertAnswers(
  questions: ReadonlyArray<OrchestrationV2UserInputQuestion>,
  inputs: Readonly<Record<string, string>>,
): Record<string, PendingUserInputAnswer> | null {
  return buildPendingUserInputAnswers(
    questions,
    Object.fromEntries(
      questions.map(({ id, options }, index) => {
        const customAnswer = inputs[textId(index)];
        return [
          id,
          {
            // Teams joins the choices of a multi-select with commas.
            selectedOptionValues: (inputs[choiceId(index)] ?? "").split(",").flatMap((choice) => {
              const option = choice === "" ? undefined : options[Number(choice)];
              return option === undefined ? [] : [option.value ?? option.label];
            }),
            ...(customAnswer === undefined ? {} : { customAnswer }),
          },
        ];
      }),
    ),
  );
}
