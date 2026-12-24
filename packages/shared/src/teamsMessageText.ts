import type { Nodes } from "hast";
import rehypeRaw from "rehype-raw";
import { unified } from "unified";

import { safeDecodeURIComponent } from "./markdownLinks.ts";

export interface TeamsMessageAttachment {
  readonly id?: string | null | undefined;
  readonly contentType?: string | null | undefined;
  readonly content?: string | null | undefined;
  readonly name?: string | null | undefined;
}

const parser = unified().use(rehypeRaw);

const BLOCKS = /^(?:p|div|h[1-6]|ul|ol|table|tr|blockquote|pre|codeblock|hr)$/;
const HOSTED_PICTURE = /\/hostedContents\/([^/]+)\/\$value/;

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

/** A Teams message as plain text, and the ids of the pictures it shows as `[picture 1]`. */
export function teamsMessageText(
  html: string,
  attachments: ReadonlyArray<TeamsMessageAttachment>,
): { readonly text: string; readonly images: ReadonlyArray<string> } {
  const images: Array<string> = [];
  const picture = (url: string, alt: string) => {
    const id = HOSTED_PICTURE.exec(url)?.[1];
    if (id === undefined) return `[${alt || "picture"}]`;
    images.push(safeDecodeURIComponent(id));
    return `[picture ${images.length}${alt ? `: ${alt}` : ""}]`;
  };

  // A card is JSON of nested elements, each with its words in one of a few properties.
  const cardText = (value: unknown): ReadonlyArray<string> => {
    if (Array.isArray(value)) return value.flatMap(cardText);
    if (typeof value !== "object" || value === null) return [];
    const {
      text,
      codeSnippet,
      type,
      url,
      altText,
      title,
      value: fact,
      ...rest
    } = value as Record<string, unknown>;
    return [
      ...(type === "Image" && typeof url === "string"
        ? [picture(url, typeof altText === "string" ? altText : "")]
        : []),
      ...[title, text, codeSnippet, fact].filter((words) => typeof words === "string"),
      ...cardText(Object.values(rest)),
    ];
  };

  const attachmentText = ({ contentType, content, name }: TeamsMessageAttachment): string => {
    const value = content ? parseJson(content) : undefined;
    if (contentType === "messageReference") {
      const quoted = value as
        | { messagePreview?: string; messageSender?: { user?: { displayName?: string } } }
        | undefined;
      return `> ${quoted?.messageSender?.user?.displayName ?? "Someone"}: ${quoted?.messagePreview ?? ""}`;
    }
    const words = contentType?.startsWith("application/vnd.microsoft.card") ? cardText(value) : [];
    return words.length > 0 ? words.join("\n") : `[file: ${name || contentType || "unknown"}]`;
  };

  const shown = new Set<TeamsMessageAttachment>();
  const textOf = (node: Nodes, code: boolean): string => {
    if (node.type === "text") {
      return code ? node.value : node.value.replace(/[\s\u00a0]+/g, " ");
    }
    if (node.type !== "element" && node.type !== "root") return "";
    const tag = node.type === "root" ? "" : node.tagName;
    const { href, src, alt, id } = node.type === "root" ? {} : node.properties;
    const inner = () =>
      node.children
        .map((child) => textOf(child, code || tag === "pre" || tag === "codeblock"))
        .join("");
    switch (tag) {
      case "br":
        return "\n";
      case "img":
        return picture(String(src ?? ""), String(alt ?? ""));
      case "emoji":
        return String(alt ?? "");
      case "at":
        return `@${inner()}`;
      case "li":
        return `\n- ${inner().trim()}`;
      case "td":
      case "th":
        return `${inner().trim()} | `;
      case "a": {
        const text = inner();
        return typeof href === "string" && href !== text.trim() ? `${text} (${href})` : text;
      }
      case "attachment": {
        const attachment = attachments.find((candidate) => candidate.id === id);
        if (attachment === undefined) return "";
        shown.add(attachment);
        return `\n${attachmentText(attachment)}\n`;
      }
      default:
        return BLOCKS.test(tag) ? `\n${inner()}\n` : inner();
    }
  };

  const body = textOf(
    parser.runSync({ type: "root", children: [{ type: "raw", value: html }] }) as Nodes,
    false,
  );
  const rest = attachments.filter((attachment) => !shown.has(attachment)).map(attachmentText);
  const text = [body, ...rest]
    .join("\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n (?=\S)/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, images };
}
