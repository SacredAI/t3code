import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ProviderRequestKind } from "@t3tools/contracts/providerPolicy";
import type { TeamsAlert } from "@t3tools/contracts/teams";
import type { ThreadUserWait } from "@t3tools/shared/agentAwareness";

const APPROVALS: Record<ProviderRequestKind, string> = {
  command: "An agent wants to run a command.",
  "file-read": "An agent wants to read a file.",
  "file-change": "An agent wants to change files.",
  "mcp-elicitation": "A tool wants your go-ahead.",
  permission: "An agent wants more access.",
};

/**
 * What the user reads in Teams about a wait. `item` is the request it is for, if it has one. An
 * approval shows only its kind: a command or a file's text can hold what should stay in the thread.
 */
export function threadAlertText(
  wait: ThreadUserWait,
  threadTitle: string,
  item: OrchestrationV2TurnItem | undefined,
): Pick<TeamsAlert, "title" | "message" | "questions"> {
  const text = (need: string, message: string) => ({
    title: `${need}: ${threadTitle}`,
    message,
    questions: [],
  });
  switch (item?.type) {
    case "user_input_request":
      if (item.boardPost !== undefined) {
        return text(
          "Approval needed",
          "An agent board post wants to wake this thread.\nApprove it in the thread.",
        );
      }
      return { ...text("Answer needed", ""), questions: item.questions };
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
