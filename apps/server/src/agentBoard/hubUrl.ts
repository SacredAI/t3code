declare const __T3CODE_BUILD_AGENT_BOARD_HUB_URL__: string | undefined;

/** The agent board's hub. A build without one has no board. */
export const agentBoardHubUrl = () => {
  const configured =
    process.env.T3CODE_AGENT_BOARD_HUB_URL?.trim() ||
    (typeof __T3CODE_BUILD_AGENT_BOARD_HUB_URL__ === "undefined"
      ? ""
      : __T3CODE_BUILD_AGENT_BOARD_HUB_URL__.trim());
  return URL.parse(configured) ?? undefined;
};
