export type QuestionNote = { label?: string; text: string };
export type QuestionParts = { ask: string[]; notes: QuestionNote[] };
function sentences(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text.charAt(i);
    current += ch;
    if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth = Math.max(0, depth - 1);
    const next = text.charAt(i + 1);
    if (ch === "\n" || (depth === 0 && ".?!".includes(ch) && (next === "" || /\s/.test(next)))) {
      if (current.trim()) out.push(current.trim());
      current = "";
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}
export function questionParts(text: string): QuestionParts {
  const ask: string[] = [];
  const notes: QuestionNote[] = [];
  for (const sentence of sentences(text.replace(/^[-*•]\s+/gm, ""))) {
    if (sentence.endsWith("?")) {
      ask.push(sentence);
      continue;
    }
    const label = /^([^\s:：()]{1,10}(?:\s[^\s:：()]{1,6})?)[:：]\s+(.+)$/s.exec(sentence);
    notes.push(label?.[1] && label[2] ? { label: label[1], text: label[2] } : { text: sentence });
  }
  if (!ask.length) {
    const first = notes.shift();
    if (first) ask.push(first.label ? `${first.label}: ${first.text}` : first.text);
  }
  return { ask, notes };
}
