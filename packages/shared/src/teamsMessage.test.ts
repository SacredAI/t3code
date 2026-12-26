import { expect, it } from "vite-plus/test";

import { teamsMessageBody, teamsMessagePage, teamsMessagePictures } from "./teamsMessage.ts";
import { teamsMessageText } from "./teamsMessageText.ts";

it("keeps the AI label around the message whatever HTML the message holds", () => {
  const draft = { markdown: "**Hi**\n\n</p><hr><!-- <b>x</b>", sender: "Al<ex" };
  expect(teamsMessageBody(draft, true).body.content).toBe(
    [
      "<p>🤖 <strong>Al&#x3C;ex's assistant</strong> · <em>AI agent</em></p>",
      "<hr>",
      "<p><strong>Hi</strong></p>\n&#x3C;/p>&#x3C;hr>&#x3C;!-- &#x3C;b>x&#x3C;/b>",
      "<hr>",
      "<p><em>Written by Al&#x3C;ex's AI assistant and sent from Al&#x3C;ex's account at Al&#x3C;ex's request. Replies here go to Al&#x3C;ex.</em></p>",
    ].join("\n"),
  );
  const preview = teamsMessagePage(draft, {
    recipients: "Riley <r@x.co>",
    pictures: [],
    quote: "Riley\n</blockquote><style>body{display:none}</style>",
  });
  expect(preview).toContain("Riley\n&#x3C;/blockquote>&#x3C;style>body{display:none}&#x3C;/style>");
  expect(preview).toContain(
    "<p><strong>Hi</strong></p>\n&#x3C;/p>&#x3C;hr>&#x3C;!-- &#x3C;b>x&#x3C;/b>",
  );
});

it("writes a card Teams can draw, and reads its words back", () => {
  const markdown = [
    "## Setup",
    "Run `vp i`\nthen wait",
    "![One](/a.png)\n![Two](/b.png)",
    "- first\n- second",
    "> quoted\n> twice",
    "| Step | Who |\n| --- | --- |\n| Link \\| pair | **Riley** |",
    "```ts\nconst a = 1;\n```",
  ].join("\n\n");
  const body = teamsMessageBody({ markdown, title: "Teams", sender: "Alex" }, false);
  const content = body.attachments?.[0]?.content ?? "";
  const text = (value: string, style = {}) => ({
    type: "TextBlock",
    text: value,
    wrap: true,
    ...style,
  });
  const image = (index: number, altText: string) => ({
    type: "Image",
    url: `../hostedContents/${index}/$value`,
    altText,
    size: "Stretch",
    msteams: { allowExpand: true },
  });
  const cell = (value: string, style = {}) => ({ type: "TableCell", items: [text(value, style)] });
  expect(JSON.parse(content).body.slice(1, -1)).toEqual([
    text("Teams", { size: "Large", weight: "Bolder" }),
    text("Setup", { weight: "Bolder", size: "Medium", spacing: "Large" }),
    text("Run vp i\n\nthen wait"),
    image(1, "One"),
    image(2, "Two"),
    text("- first\n- second"),
    { type: "Container", style: "emphasis", items: [text("quoted\n\ntwice")] },
    {
      type: "Table",
      firstRowAsHeader: true,
      gridStyle: "accent",
      columns: [{ width: 1 }, { width: 1 }],
      rows: [
        {
          type: "TableRow",
          cells: [cell("Step", { weight: "Bolder" }), cell("Who", { weight: "Bolder" })],
        },
        { type: "TableRow", cells: [cell("Link | pair"), cell("**Riley**")] },
      ],
    },
    { type: "CodeBlock", language: "TypeScript", codeSnippet: "const a = 1;" },
  ]);
  expect(teamsMessagePictures(markdown)).toEqual({ paths: ["/a.png", "/b.png"] });

  const read = teamsMessageText('<attachment id="card"></attachment>', body.attachments ?? []);
  expect(read.images).toEqual(["1", "2"]);
  expect(read.text).toContain("🤖 **Alex's assistant** · AI agent\nTeams\nSetup\nRun vp i");
});

it("reads mentions, links, lists, replies and pictures as text", () => {
  expect(
    teamsMessageText(
      '<attachment id="1"></attachment><p><at id="0">Riley</at>&nbsp;see <a href="https://t3.gg/pr">the PR</a><br>and <emoji alt="👍"></emoji></p><ul><li>one</li><li>two</li></ul><pre>if x:\n    y</pre><img alt="shot" src="https://graph.microsoft.com/v1.0/chats/c/messages/m/hostedContents/aWQ=/$value">',
      [
        {
          id: "1",
          contentType: "messageReference",
          content: '{"messagePreview":"Ready?","messageSender":{"user":{"displayName":"Sam"}}}',
        },
        { id: "2", contentType: "reference", name: "plan.docx" },
      ],
    ),
  ).toEqual({
    text: "> Sam: Ready?\n\n@Riley see the PR (https://t3.gg/pr)\nand 👍\n\n- one\n- two\n\nif x:\n    y\n[picture 1: shot]\n[file: plan.docx]",
    images: ["aWQ="],
  });
});

it("keeps MP4s in place without shifting hosted picture ids or publishing local paths", () => {
  const draft = {
    sender: "Alex",
    markdown: "![A](/a.png)\n\n![Demo](/private/demo.mp4)\n\n![B](/b.jpg)",
  };
  const url = "https://example.com/clip";
  const body = teamsMessageBody({ ...draft, videoUrls: new Map([[1, url]]) }, false);
  const card = JSON.parse(body.attachments?.[0]?.content ?? "");
  expect(card.version).toBe("1.6");
  expect(card.body.slice(1, -1)).toMatchObject([
    { type: "Image", url: "../hostedContents/1/$value" },
    { type: "Media", altText: "Demo", sources: [{ mimeType: "video/mp4", url }] },
    { type: "TextBlock", text: `[Open video](${url})` },
    { type: "Image", url: "../hostedContents/2/$value" },
  ]);
  expect(card.fallbackText).toContain("AI agent");
  expect(JSON.stringify(body)).not.toContain("/private/");
  const preview = teamsMessagePage(draft, {
    recipients: "Sam",
    pictures: ["first", "last"],
    videoLabels: new Map([[1, "demo.mp4"]]),
  });
  expect(preview).toMatch(/src="first".*▶ demo.mp4.*src="last"/s);
});
