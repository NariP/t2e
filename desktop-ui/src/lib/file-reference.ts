const MEDIA = /\.(?:png|jpe?g|webp|gif|avif|mp4|webm|mov|mp3|wav|m4a|ogg)$/i;
const RELATIVE =
  /^(?:\.\/)?((?:(?!\.+\/)[\w@.+-]+\/)+[\w@.+-]+\.[A-Za-z0-9]{1,8})(?::(\d{1,6}))?(?::\d+)?$/;
const ABSOLUTE = /^(\/(?!\/)[^\n:]*[^\n:/]\.[A-Za-z0-9]{1,8})(?::(\d{1,6}))?(?::\d+)?$/;
export function fileReference(text: string): { path: string; line?: number } | null {
  const trimmed = text.trim();
  const m = RELATIVE.exec(trimmed) ?? ABSOLUTE.exec(trimmed);
  if (!m?.[1]) return null;
  return m[2] ? { path: m[1], line: Number(m[2]) } : { path: m[1] };
}
function decoded(href: string): string | null {
  try {
    if (!/^file:/i.test(href)) return decodeURI(href);
    const url = new URL(href);
    return url.host && url.host !== "localhost" ? null : decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
}
export function linkedFile(href: string): { path: string; line?: number } | null {
  const path = decoded(href.trim());
  if (!path || [...path].some((c) => c.charCodeAt(0) < 0x20) || MEDIA.test(path)) return null;
  return fileReference(path);
}
