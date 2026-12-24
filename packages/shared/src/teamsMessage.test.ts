import { expect, it } from "vite-plus/test";

import { teamsMessageHtml } from "./teamsMessage.ts";

it("keeps the AI label around the message whatever HTML the message holds", () => {
  expect(teamsMessageHtml("**Hi**\n\n</p><hr><!-- <b>x</b>", "Al<ex")).toBe(
    [
      "<p>🤖 <strong>Al&#x3C;ex's assistant</strong> · <em>AI agent</em></p>",
      "<hr>",
      "<p><strong>Hi</strong></p>\n&#x3C;/p>&#x3C;hr>&#x3C;!-- &#x3C;b>x&#x3C;/b>",
      "<hr>",
      "<p><em>Written by Al&#x3C;ex's AI assistant and sent from Al&#x3C;ex's account at Al&#x3C;ex's request. Replies here go to Al&#x3C;ex.</em></p>",
    ].join("\n"),
  );
});
