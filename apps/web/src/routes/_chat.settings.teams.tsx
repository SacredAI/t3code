import { createFileRoute, Navigate } from "@tanstack/react-router";

import { TeamsSettingsPanel } from "../components/settings/TeamsSettings";
import { useHasTeamsEnvironment } from "../components/settings/useAvailableSettingsSearchItems";
import { useEnvironments } from "../state/environments";

export const Route = createFileRoute("/_chat/settings/teams")({
  component: TeamsSettingsRoute,
});

function TeamsSettingsRoute() {
  const enabled = useHasTeamsEnvironment();
  // Only redirect once every environment reported capabilities; one may enable Teams after load.
  const { isReady, environments } = useEnvironments();
  const allReported =
    isReady && environments.every((environment) => environment.serverConfig !== null);
  if (!enabled && allReported) return <Navigate to="/settings/general" replace />;
  return <TeamsSettingsPanel />;
}
