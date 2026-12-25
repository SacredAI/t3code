import type { TeamsMember } from "@t3tools/contracts/teams";
import { toHtml } from "hast-util-to-html";
import type { Code, Image, Nodes, Paragraph, Root, RootContent } from "mdast";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";

/** A Markdown message, and the first name of the person whose AI assistant wrote it. */
export interface TeamsMessageDraft {
  readonly markdown: string;
  readonly title?: string | undefined;
  readonly sender: string;
}

const parser = unified().use(remarkParse).use(remarkGfm);

// Raw HTML is shown as typed: dropping it would lose text the user approved, and passing it on
// would let a message restyle or hide its label.
const asTyped = (_state: unknown, node: { value: string }) => ({
  type: "text" as const,
  value: node.value,
});
const teamsCode = (_state: unknown, { lang, value }: Code) => ({
  type: "element" as const,
  tagName: "codeblock",
  properties: { className: [codeLanguage(lang)] },
  children: [
    {
      type: "element" as const,
      tagName: "code",
      properties: {},
      children: [{ type: "text" as const, value }],
    },
  ],
});
const pageHtml = unified()
  .use(remarkBreaks)
  .use(remarkRehype, { handlers: { html: asTyped } });
const teamsHtml = unified()
  .use(remarkBreaks)
  .use(remarkRehype, { handlers: { html: asTyped, code: teamsCode } });

/** The languages Teams colours code in. */
const CODE_LANGUAGES = [
  "Bash",
  "C",
  "Cpp",
  "CSharp",
  "Css",
  "Go",
  "Html",
  "Java",
  "JavaScript",
  "Json",
  "Perl",
  "Php",
  "PowerShell",
  "Python",
  "Sql",
  "TypeScript",
  "Xml",
];
const CODE_LANGUAGE_ALIASES: Record<string, string> = {
  "c++": "Cpp",
  cs: "CSharp",
  js: "JavaScript",
  jsx: "JavaScript",
  ps1: "PowerShell",
  py: "Python",
  sh: "Bash",
  shell: "Bash",
  ts: "TypeScript",
  tsx: "TypeScript",
  zsh: "Bash",
};
const codeLanguage = (lang: string | null | undefined) => {
  const name = lang?.toLowerCase() ?? "";
  return (
    CODE_LANGUAGE_ALIASES[name] ??
    CODE_LANGUAGES.find((language) => language.toLowerCase() === name) ??
    "PlainText"
  );
};

const isBlank = (node: Nodes) => node.type === "text" && node.value.trim() === "";

/** The pictures of a paragraph that holds nothing else, which is how a card can show them. */
const picturesOf = (node: Paragraph): ReadonlyArray<Image> | undefined => {
  const pictures = node.children.filter((child) => child.type === "image");
  return pictures.length > 0 &&
    node.children.every(
      (child) => child.type === "image" || child.type === "break" || isBlank(child),
    )
    ? pictures
    : undefined;
};

const withDescendants = (node: Nodes): ReadonlyArray<Nodes> => [
  node,
  ...("children" in node ? node.children.flatMap(withDescendants) : []),
];

const picturesIn = (tree: Root) =>
  withDescendants(tree).flatMap((node) =>
    node.type === "paragraph" ? (picturesOf(node) ?? []) : [],
  );

/** The files of the pictures `markdown` shows, in order, or why Teams cannot show it. */
export function teamsMessagePictures(
  markdown: string,
): { readonly paths: ReadonlyArray<string> } | { readonly problem: string } {
  const tree = parser.parse(markdown);
  const nodes = withDescendants(tree);
  const pictures = picturesIn(tree);
  if (nodes.some((node) => node.type === "image" && !pictures.includes(node))) {
    return { problem: "Put each picture in its own paragraph." };
  }
  if (
    nodes.some(
      (node) =>
        node.type === "definition" ||
        node.type === "footnoteDefinition" ||
        node.type === "imageReference",
    )
  ) {
    return { problem: "Write links and pictures inline: Teams has no references or footnotes." };
  }
  if (
    nodes.some(
      (node) =>
        node.type === "listItem" &&
        node.children.some((child) => child.type !== "paragraph" && child.type !== "list"),
    )
  ) {
    return { problem: "Lists can hold only text. Move code, quotes, tables and pictures out." };
  }
  return { paths: pictures.map(({ url }) => url) };
}

const labelText = (sender: string) => `${sender}'s assistant`;
const footerText = (sender: string) =>
  `Written by ${sender}'s AI assistant and sent from ${sender}'s account at ${sender}'s request. Replies here go to ${sender}.`;
const escapeText = (text: string) => toHtml({ type: "text", value: text });

/** `pictures` are the sources to show in place of the files the Markdown names. */
const bodyHtml = (
  processor: typeof pageHtml,
  markdown: string,
  pictures: ReadonlyArray<string>,
) => {
  const tree = parser.parse(markdown);
  for (const [index, picture] of picturesIn(tree).entries()) picture.url = pictures[index] ?? "";
  return toHtml(processor.runSync(tree));
};

/** Where Graph finds the picture sent at `index` with the message. */
const hostedPicture = (index: number) => `../hostedContents/${index + 1}/$value`;

/** An ordinary Teams message between lines that say an AI agent wrote it. */
function plainMessage({ markdown, title, sender }: TeamsMessageDraft): string {
  const pictures = picturesIn(parser.parse(markdown)).map((_, index) => hostedPicture(index));
  return [
    `<p>🤖 <strong>${escapeText(labelText(sender))}</strong> · <em>AI agent</em></p>`,
    "<hr>",
    ...(title ? [`<h3>${escapeText(title)}</h3>`] : []),
    bodyHtml(teamsHtml, markdown, pictures),
    "<hr>",
    `<p><em>${escapeText(footerText(sender))}</em></p>`,
  ].join("\n");
}

type CardElement = { readonly type: string; readonly [property: string]: unknown };

const textBlock = (text: string, style: Record<string, unknown> = {}): CardElement => ({
  type: "TextBlock",
  text,
  wrap: true,
  ...style,
});

/** Markdown as an Adaptive Card, labelled as written by an AI agent. */
function cardMessage({ markdown, title, sender }: TeamsMessageDraft) {
  let pictures = 0;
  /** The Markdown of `nodes`, which a text block reads itself, except for inline code. */
  const source = (nodes: ReadonlyArray<Nodes>, quotes: number) => {
    const start = nodes[0]?.position?.start.offset;
    const end = nodes.at(-1)?.position?.end.offset;
    if (start === undefined || end === undefined) return "";
    const text = markdown.slice(start, end).replace(/`([^`]+)`/g, "$1");
    return quotes === 0
      ? text
      : text.replace(new RegExp(String.raw`^(?:[ \t]*>[ \t]?){1,${quotes}}`, "gm"), "");
  };
  const elements = (node: RootContent, quotes: number): ReadonlyArray<CardElement> => {
    switch (node.type) {
      case "heading":
        return [
          textBlock(source(node.children, quotes), {
            weight: "Bolder",
            size: "Medium",
            spacing: "Large",
          }),
        ];
      case "paragraph":
        return (
          picturesOf(node)?.map(({ alt }) => ({
            type: "Image",
            url: hostedPicture(pictures++),
            altText: alt ?? "",
            size: "Stretch",
            msteams: { allowExpand: true },
          })) ??
            // A text block joins lines that only a single newline parts.
            [textBlock(source(node.children, quotes).replace(/(?: *|\\)\n/g, "\n\n"))]
        );
      case "list":
        return [textBlock(source([node], quotes))];
      case "code":
        return [{ type: "CodeBlock", language: codeLanguage(node.lang), codeSnippet: node.value }];
      case "blockquote":
        return [
          {
            type: "Container",
            style: "emphasis",
            items: node.children.flatMap((child) => elements(child, quotes + 1)),
          },
        ];
      case "thematicBreak":
        return [{ type: "Container", separator: true, items: [] }];
      case "table":
        return [
          {
            type: "Table",
            firstRowAsHeader: true,
            gridStyle: "accent",
            columns: node.children[0]?.children.map(() => ({ width: 1 })) ?? [],
            rows: node.children.map((row, index) => ({
              type: "TableRow",
              cells: row.children.map((cell) => ({
                type: "TableCell",
                items: [
                  textBlock(
                    source(cell.children, quotes).replaceAll("\\|", "|"),
                    index === 0 ? { weight: "Bolder" } : {},
                  ),
                ],
              })),
            })),
          },
        ];
      default:
        return [textBlock(source([node], quotes))];
    }
  };
  return {
    type: "AdaptiveCard",
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    version: "1.5",
    fallbackText: title || markdown,
    msteams: { width: "Full" },
    body: [
      {
        type: "Container",
        style: "emphasis",
        bleed: true,
        items: [textBlock(`🤖 **${labelText(sender)}** · AI agent`)],
      },
      ...(title ? [textBlock(title, { size: "Large", weight: "Bolder" })] : []),
      ...parser.parse(markdown).children.flatMap((node) => elements(node, 0)),
      textBlock(footerText(sender), { isSubtle: true, size: "Small", separator: true }),
    ],
  };
}

/**
 * What Graph takes for the message: a card, or with `plain` an ordinary message. Its pictures are
 * hosted contents numbered from 1, in the order `teamsMessagePictures` lists them.
 */
export function teamsMessageBody(draft: TeamsMessageDraft, plain: boolean) {
  if (plain) return { body: { contentType: "html", content: plainMessage(draft) } };
  return {
    body: { contentType: "html", content: '<attachment id="card"></attachment>' },
    attachments: [
      {
        id: "card",
        contentType: "application/vnd.microsoft.card.adaptive",
        content: JSON.stringify(cardMessage(draft)),
      },
    ],
  };
}

/**
 * What a Teams workflow's webhook takes for a card to the user from T3 Code itself. `id` is in the
 * card where nobody sees it, to tell which card a reply quotes.
 */
export function teamsWebhookCard(card: {
  readonly id: string;
  readonly title: string;
  readonly message: string;
  readonly threadUrl?: string | undefined;
  /** Whom the workflow messages. One workflow serves everyone in an organization. */
  readonly recipient: string;
}) {
  return {
    type: "message",
    recipient: card.recipient,
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        contentUrl: null,
        content: {
          type: "AdaptiveCard",
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          version: "1.4",
          fallbackText: card.title,
          msteams: { width: "Full" },
          body: [
            textBlock(card.title, { id: card.id, size: "Large", weight: "Bolder" }),
            // A text block joins lines that only a single newline parts.
            textBlock(card.message.replace(/\n+/g, "\n\n")),
          ],
          ...(card.threadUrl === undefined
            ? {}
            : {
                actions: [{ type: "Action.OpenUrl", title: "Open thread", url: card.threadUrl }],
              }),
        },
      },
    ],
  };
}

const memberText = ({ name, email }: TeamsMember) => (email ? `${name} <${email}>` : name);

/** Everyone who gets a message, as the person who approves it reads them. */
export const teamsRecipients = (members: ReadonlyArray<TeamsMember>) =>
  members.map(memberText).join(", ");

/** The message as a page for the person who approves it, with its pictures' `data:` URLs. */
export function teamsMessagePage(
  draft: TeamsMessageDraft,
  options: { readonly recipients: string; readonly pictures: ReadonlyArray<string> },
): string {
  const { title, sender, markdown } = draft;
  return `<style>
.to{margin:0 0 8px;color:var(--muted-foreground);font-size:12px;overflow-wrap:anywhere}
.card{border:1px solid var(--border);border-radius:var(--radius);background:var(--card);overflow:hidden}
.label{padding:8px 14px;background:var(--muted)}
.content{padding:4px 14px 10px;overflow-wrap:anywhere}
.content h1,.content h2,.content h3,.content h4{font-size:15px;margin:14px 0 6px}
.content .title{font-size:18px;margin:10px 0}
img{display:block;max-width:100%;margin:8px 0}
table{border-collapse:collapse;width:100%}td,th{border:1px solid var(--border);padding:4px 8px;text-align:left}
pre{background:var(--code-background);color:var(--code-foreground);padding:8px;overflow:auto}
blockquote{margin:8px 0;padding:4px 12px;background:var(--muted)}
hr{border:0;border-top:1px solid var(--border)}
.footer{margin:12px 0 0;border-top:1px solid var(--border);padding-top:8px;color:var(--muted-foreground);font-size:12px}
</style>
<p class="to">To: ${escapeText(options.recipients)}</p>
<div class="card"><div class="label">🤖 <strong>${escapeText(labelText(sender))}</strong> · AI agent</div>
<div class="content">${title ? `<h1 class="title">${escapeText(title)}</h1>` : ""}${bodyHtml(pageHtml, markdown, options.pictures)}
<p class="footer">${escapeText(footerText(sender))}</p></div></div>`;
}
