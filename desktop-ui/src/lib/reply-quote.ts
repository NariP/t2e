import { create } from "zustand";
import { currentText } from "./translation.ts";
export type Quote = { messageId: string; author: string; text: string; task?: string };
const useQuotes = create<Record<string, Quote>>(() => ({}));
export function setQuote(sessionId: string, quote: Quote | null) {
  useQuotes.setState((old) => {
    if (quote) return { ...old, [sessionId]: quote };
    if (!(sessionId in old)) return old;
    const next = { ...old };
    delete next[sessionId];
    return next;
  }, true);
}
export function useQuote(sessionId: string | undefined) {
  return useQuotes((quotes) => (sessionId ? quotes[sessionId] : undefined));
}
export function quoteText(message: string, selected: string) {
  const picked = selected.trim();
  return picked || message.trim().split(/\n\s*\n/)[0] || "";
}
export function withQuote(prompt: string, quote: Quote | undefined) {
  if (!quote) return prompt;
  const t = currentText();
  const about = quote.task
    ? `${quote.author} (sessionId: ${quote.task})`
    : t("Reply to {author}’s message", "{author}의 메시지에 답글", { author: quote.author });
  return `> ${about}:\n${quote.text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n")}\n\n${prompt}`;
}
