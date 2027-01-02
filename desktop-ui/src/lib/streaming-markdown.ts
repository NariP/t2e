export function streamingMarkdown(text: string) {
  if (text.length < 600 || /^[ \t]*\[[^\]\n]+\]:/mu.test(text)) return [text];
  const chunks: string[] = [];
  let start = 0;
  let fence = "";
  for (const line of text.matchAll(/[^\n]*\n|[^\n]+$/gu)) {
    const row = line[0];
    if (fence) {
      const close = /^ {0,3}(`+|~+)[ \t]*\r?\n?$/u.exec(row)?.[1];
      if (close && close[0] === fence[0] && close.length >= fence.length) fence = "";
      continue;
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(row);
    if (open?.[1]) fence = open[1];
    const end = line.index + row.length;
    if (
      !row.trim() &&
      row.endsWith("\n") &&
      end - start >= 800 &&
      end < text.length &&
      !/^[ \t\r\n]/u.test(text[end] ?? "")
    ) {
      chunks.push(text.slice(start, end));
      start = end;
    }
  }
  chunks.push(text.slice(start));
  return chunks;
}
