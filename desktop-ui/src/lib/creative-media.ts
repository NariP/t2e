import type { Text } from "@/features/organizations/language";
import { fileReference } from "./file-reference.ts";
import { currentText } from "./translation.ts";
import type { Workspace } from "./workspace";
export type MediaKind = "image" | "video" | "audio";
export type MediaItem = {
  id: string;
  name: string;
  kind: MediaKind;
  url?: string;
  path?: string;
  projectId?: string;
  sessionId?: string;
  attachmentId?: string;
  org?: string;
  source?: string;
  sessionTitle?: string;
  mentioned?: boolean;
};
export const mediaMime: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
};
export function mediaKind(value: string): MediaKind | undefined {
  const ext = (value.split(/[?#]/)[0] ?? "").split(".").pop()?.toLowerCase() || "";
  return mediaMime[ext]?.split("/")[0] as MediaKind | undefined;
}
function localPath(value: string): string | null {
  try {
    if (!/^file:/i.test(value)) return decodeURI(value);
    const url = new URL(value);
    if (url.host && url.host !== "localhost") return null;
    return decodeURIComponent(url.pathname);
  } catch {
    return null;
  }
}
function outputName() {
  const t = currentText();
  return t("Output", "결과물");
}
export function mediaReference(
  raw: string,
  projectId: string,
  name: string,
  kind?: MediaKind,
  sessionId?: string,
): MediaItem | null {
  const value = localPath(raw.trim());
  if (value === null) return null;
  if (!value || [...value].some((c) => c.charCodeAt(0) < 0x20)) return null;
  const local = value.startsWith("/") && !value.startsWith("//");
  const named = mediaKind(local ? value.replace(/[?#]/g, "_") : value);
  const type = local ? named : named || kind;
  if (!type) return null;
  if (local)
    return {
      id: `${projectId}:${value}`,
      projectId,
      ...(sessionId ? { sessionId } : {}),
      path: value,
      name: name || value.split("/").pop() || outputName(),
      kind: type,
    };
  try {
    const u = new URL(raw);
    if (!["https:", "http:"].includes(u.protocol) || u.username || u.password) return null;
    return { id: u.href, projectId, url: u.href, name: name || outputName(), kind: type };
  } catch {
    return null;
  }
}
function sharedMedia(text: string, projectId: string, sessionId?: string) {
  const rows: { item: MediaItem; embedded: boolean }[] = [];
  const prose = text.replace(/```[\s\S]*?(?:```|$)/g, "").replace(/`[^`\n]*`/g, "");
  for (const match of prose.matchAll(
    /(!?)\[([^\]\n]*)\]\((?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\)/g,
  )) {
    const embedded = !!match[1];
    const item = mediaReference(
      match[3] || match[4] || "",
      projectId,
      match[2] ?? "",
      embedded ? "image" : undefined,
      sessionId,
    );
    if (item) rows.push({ item: { ...item, sessionId }, embedded });
  }
  return rows;
}
export function fileMedia(path: string, projectId: string, sessionId: string): MediaItem | null {
  const kind = mediaKind(path);
  if (!kind) return null;
  const name = path.split("/").pop() ?? path;
  return { id: `${projectId}:${path}`, projectId, sessionId, path, name, kind };
}
export function writtenMedia(raw: string, projectId: string, sessionId: string): MediaItem | null {
  const text = raw.trim();
  const absolute = /^(?:file:\/\/)?\/(?!\/)[^\n]+\.\w{2,5}$/iu.test(text);
  if (absolute) {
    const item = mediaReference(text, projectId, "", undefined, sessionId);
    return item && { ...item, mentioned: true };
  }
  const path = fileReference(text)?.path;
  const item = path ? fileMedia(path, projectId, sessionId) : null;
  return item && { ...item, mentioned: true };
}
function mentions(text: string, projectId: string, sessionId: string, linked: MediaItem[]) {
  const prose = text.replace(/```[\s\S]*?(?:```|$)/g, "");
  return [...prose.matchAll(/`([^`\n]+)`/g)].flatMap((match) => {
    const item = writtenMedia(match[1] ?? "", projectId, sessionId);
    const path = item?.path;
    if (!path) return [];
    const isLinked = linked.some((row) => row.path === path || row.path?.endsWith(`/${path}`));
    return isLinked ? [] : [item];
  });
}
export function linkedMedia(text: string, projectId: string, sessionId: string): MediaItem[] {
  const rows = sharedMedia(text, projectId, sessionId);
  const embedded = new Set(rows.filter((row) => row.embedded).map((row) => row.item.id));
  const linked = rows.map((row) => row.item);
  return uniqueMedia(
    [...linked, ...mentions(text, projectId, sessionId, linked)].filter(
      (item) => item.path && item.kind !== "audio" && !embedded.has(item.id),
    ),
  );
}
export function conversationMedia(data: Workspace, t: Text): MediaItem[] {
  const rows = new Map<string, MediaItem>();
  for (const session of data.sessions) {
    const project = data.projects.find((p) => p.id === session.projectId);
    if (!project) continue;
    for (const message of session.messages) {
      for (const file of message.attachments || []) {
        const [kind = ""] = file.mime.split("/");
        if (!["image", "video", "audio"].includes(kind)) continue;
        const id = `attachment:${project.id}:${file.id}`;
        rows.set(id, {
          id,
          projectId: project.id,
          sessionId: session.id,
          attachmentId: file.id,
          name: file.name,
          kind: kind as MediaKind,
          org: project.org,
          source: t("Chat attachment", "채팅 첨부"),
          sessionTitle: session.title,
        });
      }
      if (message.role === "user") continue;
      for (const { item } of sharedMedia(message.text, project.id, session.id)) {
        rows.set(`${project.id}:${item.id}`, {
          ...item,
          org: project.org,
          source: t("Shared in a chat", "대화에서 공유"),
          sessionTitle: session.title,
        });
      }
    }
  }
  return [...rows.values()].reverse();
}
export function uniqueMedia(items: MediaItem[]): MediaItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.projectId || ""}:${item.path || item.url || item.attachmentId || item.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
