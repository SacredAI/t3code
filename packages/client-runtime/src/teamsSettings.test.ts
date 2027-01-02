import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";

import { teamsReviewChatForAll, teamsScopeSummary } from "./teamsSettings.ts";

it("shows every chat that skips review when machines have different lists", () => {
  const machine = (label: string, chatsWithoutReview: Record<string, string>, sends = true) => {
    const environmentId = EnvironmentId.make(label);
    return {
      environmentId,
      label,
      managedPolicy: undefined,
      settings: {
        ...DEFAULT_SERVER_SETTINGS.teams,
        sendFrom: sends ? environmentId : null,
        chatsWithoutReview: Object.fromEntries(
          Object.entries(chatsWithoutReview).map(([id, note]) => [id, { name: id, note }]),
        ),
      },
    };
  };
  const { chatsWithoutReview } = teamsScopeSummary([
    machine("Mini", { everywhere: "", one: "Code", differs: "Code" }),
    machine("Laptop", { everywhere: "", differs: "" }),
    machine("Off", {}, false),
  ]);
  expect(chatsWithoutReview).toEqual([
    { id: "everywhere", name: "everywhere", note: "", onlyOn: null },
    { id: "one", name: "one", note: "Code", onlyOn: ["Mini"] },
    { id: "differs", name: "differs", note: null, onlyOn: null },
  ]);
  expect(chatsWithoutReview.map(teamsReviewChatForAll)).toEqual([
    null,
    { one: { name: "one", note: "Code" } },
    null,
  ]);
});
