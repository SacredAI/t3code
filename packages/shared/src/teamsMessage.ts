import { toHtml } from "hast-util-to-html";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";

// Raw HTML is shown as typed: dropping it would lose text the user approved, and passing it on
// would let a message restyle or hide its label.
const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkBreaks)
  .use(remarkRehype, {
    handlers: { html: (_state, node: { value: string }) => ({ type: "text", value: node.value }) },
  });

const escapeText = (text: string) => toHtml({ type: "text", value: text });

/** A Markdown message as Teams HTML, between lines that say an AI agent wrote it for `sender`. */
export function teamsMessageHtml(markdown: string, sender: string): string {
  const name = escapeText(sender);
  const body = toHtml(processor.runSync(processor.parse(markdown)));
  return [
    `<p>🤖 <strong>${name}'s assistant</strong> · <em>AI agent</em></p>`,
    "<hr>",
    body,
    "<hr>",
    `<p><em>Written by ${name}'s AI assistant and sent from ${name}'s account at ${name}'s request. Replies here go to ${name}.</em></p>`,
  ].join("\n");
}
