import type {
  OrchestrationV2TurnItem,
  OrchestrationV2UserInputQuestion,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderRequestKind } from "@t3tools/contracts/providerPolicy";
import type { TeamsAlert } from "@t3tools/contracts/teams";
import type { ThreadUserWait } from "@t3tools/shared/agentAwareness";

const MAX_LENGTH = 4_000;

const APPROVALS: Record<ProviderRequestKind, string> = {
  command: "An agent wants to run a command.",
  "file-read": "An agent wants to read a file.",
  "file-change": "An agent wants to change files.",
  "mcp-elicitation": "A tool wants your go-ahead.",
  permission: "An agent wants more access.",
};

const letterOf = (index: number) => String.fromCharCode(65 + index);

const questionText = (
  { question, options }: OrchestrationV2UserInputQuestion,
  number: string,
): string =>
  [
    `${number}${question}`,
    ...options.map(
      ({ label, description }, index) =>
        `**${letterOf(index)}.** ${label}${description === label ? "" : `: ${description}`}`,
    ),
  ].join("\n");

const howToReply = (questions: ReadonlyArray<OrchestrationV2UserInputQuestion>) =>
  questions.length === 1
    ? "Reply to this message to answer."
    : `Reply to this message with ${questions.length} lines, one answer each.`;

/**
 * What the user reads in Teams about a wait. `item` is the request it is for, if it has one. An
 * approval shows only its kind: a command or a file's text can hold what should stay in the thread.
 */
export function threadAlertText(
  wait: ThreadUserWait,
  threadTitle: string,
  item: OrchestrationV2TurnItem | undefined,
): Pick<TeamsAlert, "title" | "message" | "howToReply"> {
  const text = (need: string, message: string) => ({
    title: `${need}: ${threadTitle}`,
    message:
      message.length > MAX_LENGTH ? `${message.slice(0, MAX_LENGTH).toWellFormed()}…` : message,
  });
  switch (item?.type) {
    case "user_input_request": {
      const { questions } = item;
      const numbered = questions.map((question, index) =>
        questionText(question, questions.length === 1 ? "" : `${index + 1}. `),
      );
      return {
        ...text("Answer needed", numbered.join("\n")),
        howToReply: howToReply(questions),
      };
    }
    case "approval_request":
      return text("Approval needed", `${APPROVALS[item.requestKind]}\nApprove it in the thread.`);
    case "secret_request":
      return text("Input needed", `${item.label}\n${item.reason}\nEnter it in the thread.`);
    case "link_request":
      return text("Link needed", `${item.reason}\nLink the machine in the thread.`);
    default:
      return wait.kind === "action"
        ? text("Action needed", "An agent waits for a step only you can take, such as a sign-in.")
        : text("Input needed", "An agent waits for you in the thread.");
  }
}

type Answer = string | ReadonlyArray<string>;

function answerOf(question: OrchestrationV2UserInputQuestion, reply: string): Answer | undefined {
  const optionFor = (text: string) => {
    const wanted = text.trim().replace(/[.)]$/, "").toLowerCase();
    const option =
      question.options.find(({ label }) => label.toLowerCase() === text.trim().toLowerCase()) ??
      question.options.find((_, index) => letterOf(index).toLowerCase() === wanted);
    return option === undefined ? undefined : (option.value ?? option.label);
  };
  const one = optionFor(reply);
  if (one !== undefined) return question.multiSelect === true ? [one] : one;
  if (question.multiSelect === true) {
    const several = reply.split(",").map(optionFor);
    if (several.every((value) => value !== undefined)) return [...new Set(several)];
  }
  return question.allowCustomAnswer === false ? undefined : reply;
}

/** The answers a reply gives, keyed by question id, or what the user has to change. */
export function answersFromReply(
  questions: ReadonlyArray<OrchestrationV2UserInputQuestion>,
  reply: string,
): { readonly answers: Record<string, Answer> } | { readonly problem: string } {
  const lines =
    questions.length === 1
      ? [reply.trim()]
      : reply
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line !== "");
  if (lines.length !== questions.length) {
    return { problem: `Reply with ${questions.length} lines, one answer each.` };
  }
  const answers: Record<string, Answer> = {};
  for (const [index, question] of questions.entries()) {
    const line = lines[index] ?? "";
    const answer = answerOf(
      question,
      questions.length === 1 ? line : line.replace(new RegExp(`^${index + 1}[.):]\\s*`), ""),
    );
    if (answer === undefined) {
      return { problem: `Answer "${question.question}" with one of its letters.` };
    }
    answers[question.id] = answer;
  }
  return { answers };
}
