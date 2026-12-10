import type { Workspace } from "./workspace";
export type MediaKind = "image" | "video" | "audio";
export type MediaItem = {
  id: string;
  name: string;
  kind: MediaKind;
  url?: string;
  path?: string;
  projectId?: string;
  attachmentId?: string;
  org?: string;
  source?: string;
  sessionTitle?: string;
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
export function mediaReference(
  raw: string,
  projectId: string,
  name: string,
  kind?: MediaKind,
): MediaItem | null {
  let value = raw.trim();
  try {
    value = decodeURI(value);
  } catch {
    return null;
  }
  if (!value || [...value].some((c) => c.charCodeAt(0) < 0x20)) return null;
  const type = mediaKind(value) || kind;
  if (!type) return null;
  if (value.startsWith("/") && !value.startsWith("//"))
    return {
      id: `${projectId}:${value}`,
      projectId,
      path: value,
      name: name || value.split("/").pop() || "결과물",
      kind: type,
    };
  try {
    const u = new URL(raw);
    if (!["https:", "http:"].includes(u.protocol) || u.username || u.password) return null;
    return { id: u.href, projectId, url: u.href, name: name || "결과물", kind: type };
  } catch {
    return null;
  }
}
export function conversationMedia(data: Workspace): MediaItem[] {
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
          attachmentId: file.id,
          name: file.name,
          kind: kind as MediaKind,
          org: project.org,
          source: "채팅 첨부",
          sessionTitle: session.title,
        });
      }
      if (message.role === "user") continue;
      const text = message.text.replace(/```[\s\S]*?```/g, "");
      for (const match of text.matchAll(
        /(!?)\[([^\]\n]*)\]\((?:<([^>]+)>|([^\s)]+))(?:\s+"[^"]*")?\)/g,
      )) {
        const item = mediaReference(
          match[3] || match[4] || "",
          project.id,
          match[2] ?? "",
          match[1] ? "image" : undefined,
        );
        if (item)
          rows.set(`${project.id}:${item.id}`, {
            ...item,
            org: project.org,
            source: "대화에서 공유",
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
