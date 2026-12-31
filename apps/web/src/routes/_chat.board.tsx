import { createFileRoute } from "@tanstack/react-router";

import { AgentBoardPage } from "../components/agentBoard/AgentBoardPage";

export const Route = createFileRoute("/_chat/board")({
  component: AgentBoardPage,
});
