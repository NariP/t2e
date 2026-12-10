export function fileReference(text: string): { path: string; line?: number } | null {
  const m =
    /^(?:\.\/)?((?:(?!\.+\/)[\w@.+-]+\/)+[\w@.+-]+\.[A-Za-z0-9]{1,8})(?::(\d{1,6}))?(?::\d+)?$/.exec(
      text.trim(),
    );
  return m?.[1] ? { path: m[1], line: m[2] ? Number(m[2]) : undefined } : null;
}
