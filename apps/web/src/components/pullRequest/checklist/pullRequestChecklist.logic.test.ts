import { describe, expect, it } from "vite-plus/test";

import {
  completeRequesterChecklist,
  completeReviewerChecklist,
  stackLayersLandingWith,
} from "./pullRequestChecklist.logic";

const TEMPLATE = [
  "**Issues Fixed**",
  "fixes #xxxx",
  "",
  "- **Final assessed risk**: <!-- Low / Medium / High / Very High -->",
  "",
  "## Requester",
  "",
  "- [ ] Working - Proven to work.",
  "- [na] Performance - Not relevant.",
  "",
  "> - If a checkbox is **not relevant**, replace `[ ]` with `[na]` (don’t check it).",
  "",
  "## Reviewer",
  "",
  "- [ ] Proven - Author has proven this to work.",
  "",
  "<details>",
  "",
  "## Actions Troubleshooting",
  "- [ ] Not a reviewer item.",
].join("\r\n");

describe("pull request checklists", () => {
  it("fills the requester side and leaves the reviewer side and reminders alone", () => {
    const body = completeRequesterChecklist(TEMPLATE, {
      headBranch: "20760-20761-embedded-identity",
      risk: "Medium",
    });

    expect(body.split("\r\n")).toEqual([
      "**Issues Fixed**",
      "fixes #20760",
      "fixes #20761",
      "",
      "- **Final assessed risk**: Medium",
      "",
      "## Requester",
      "",
      "- [x] Working - Proven to work.",
      "- [na] Performance - Not relevant.",
      "",
      "> - If a checkbox is **not relevant**, replace `[ ]` with `[na]` (don’t check it).",
      "",
      "## Reviewer",
      "",
      "- [ ] Proven - Author has proven this to work.",
      "",
      "<details>",
      "",
      "## Actions Troubleshooting",
      "- [ ] Not a reviewer item.",
    ]);
  });

  it("ticks only the reviewer section", () => {
    const body = completeReviewerChecklist(TEMPLATE).split("\r\n");

    expect(body).toContain("- [x] Proven - Author has proven this to work.");
    expect(body).toContain("- [ ] Working - Proven to work.");
    expect(body).toContain("- [ ] Not a reviewer item.");
  });
});

describe("stackLayersLandingWith", () => {
  const layer = (number: number, state: "open" | "closed" | "merged", isDraft = false) => ({
    number,
    state,
    isDraft,
    headBranch: `layer-${number}`,
    headSha: `head-${number}`,
  });
  const stack = (...layers: ReadonlyArray<ReturnType<typeof layer>>) => ({
    id: "stack",
    number: 1,
    url: "https://github.com/owner/repo/stack/1",
    base: "develop",
    layers,
  });

  it("approves only the unmerged layers up to the chosen one, lowest first", () => {
    const layers = [layer(10, "merged"), layer(11, "open"), layer(12, "open"), layer(13, "open")];

    expect(stackLayersLandingWith(stack(...layers), 12)).toEqual([
      { number: 11, headSha: "head-11" },
      { number: 12, headSha: "head-12" },
    ]);
  });

  it.each([layer(11, "open", true), layer(11, "closed")])(
    "refuses a stack with a lower layer the host will not merge",
    (blocked) => {
      expect(stackLayersLandingWith(stack(blocked, layer(12, "open")), 12)).toBeNull();
    },
  );
});
