type Reply = { role: string; text: string; author?: string; internal?: boolean };
export function lastReplyLine(session: { messages?: Reply[] }): string {
  const reply = [...(session.messages || [])]
    .reverse()
    .find(
      (m) => m.role === "assistant" && !m.internal && m.author !== "system" && m.author !== "git",
    );
  if (!reply) return "";
  const text = reply.text.replace(/```[\s\S]*?(```|$)/g, "");
  for (const raw of text.split("\n")) {
    const line = raw
      .replace(/^[\s>#*\-]+/, "")
      .replace(/[*_`]/g, "")
      .trim();
    if (line && !/^\|?[\s:|-]+\|?$/.test(line)) return line.slice(0, 120);
  }
  return "";
}
