import { isHtmlPath } from "./html-preview.ts";

export type PageKind = "html" | "markdown";
const MARKDOWN = /\.(?:md|markdown|mdx)$/i;
const OUTSIDE = /^(?:[a-z][a-z\d+.-]*:|\/|#|\?|$)/i;

export function pageKind(path: string): PageKind | null {
  if (isHtmlPath(path)) return "html";
  return MARKDOWN.test(path) ? "markdown" : null;
}

export function splitFrontMatter(text: string): { front: string; body: string } {
  const found = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  return found
    ? { front: found[1] ?? "", body: text.slice(found[0].length) }
    : { front: "", body: text };
}

function plain(href: string): string | null {
  try {
    return decodeURIComponent(href);
  } catch {
    return null;
  }
}

export function besideFile(file: string, href: string): { path: string; line?: number } | null {
  if (OUTSIDE.test(href)) return null;
  const [address = "", part = ""] = href.split("#");
  const target = plain(address.split("?")[0] ?? "");
  if (!target || target.endsWith("/")) return null;
  const root = file.startsWith("/") ? "/" : "";
  const steps = file.split("/").slice(0, -1).filter(Boolean);
  for (const step of target.split("/")) {
    if (!step || step === ".") continue;
    const canGoUp = steps.length > 0 && steps.at(-1) !== "..";
    if (step !== "..") steps.push(step);
    else if (canGoUp) steps.pop();
    else if (!root) steps.push(step);
  }
  const line = /^L(\d{1,6})\b/.exec(part)?.[1];
  const path = root + steps.join("/");
  return line ? { path, line: Number(line) } : { path };
}
