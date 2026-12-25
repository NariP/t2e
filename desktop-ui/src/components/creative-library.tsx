import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { perWorkspace, sameList, sameRows, useWorkspaceSelect } from "@/lib/bots";
import { type MediaItem, conversationMedia, uniqueMedia } from "@/lib/creative-media";
import { errorMessage } from "@/lib/error-text";
import { readRecords, watchRecords } from "@/lib/records";
import { remoteWorkspace } from "@/lib/workspace";
import { useWorkspaceDetails } from "@/lib/workspace-store";
import { useEffect, useState } from "react";
import { MediaPreviewButton } from "./media-preview";
import { Button } from "./ui/button";

const conversationByText = new Map<Text, ReturnType<typeof perWorkspace<MediaItem[]>>>();
function conversationOf(t: Text) {
  const known = conversationByText.get(t);
  if (known) return known;
  const made = perWorkspace((data) => conversationMedia(data, t));
  conversationByText.set(t, made);
  return made;
}
export function CreativeLibrary({
  organizations,
  thread,
  kind,
  search,
}: { organizations: string[]; thread?: string; kind: string; search: string }) {
  const t = useText();
  const [registered, set] = useState<MediaItem[]>([]);
  const [error, fail] = useState("");
  const [limit, more] = useState(48);
  const ids = useWorkspaceSelect(
    (data) =>
      data.sessions
        .filter(
          (s) =>
            (!thread || s.id === thread) &&
            data.projects.some((p) => p.id === s.projectId && organizations.includes(p.org)),
        )
        .map((s) => s.id),
    sameList,
  );
  useWorkspaceDetails(ids);
  const conversation = useWorkspaceSelect(conversationOf(t), sameRows);
  useEffect(() => {
    if (remoteWorkspace || thread) return;
    let live = true;
    const refresh = () =>
      void readRecords<MediaItem[]>("creative-media", [])
        .then((rows) => {
          if (live) set(rows);
        })
        .catch((e) => {
          if (live)
            fail(
              errorMessage(e, {
                en: "Could not load the creation history.",
                ko: "생성 기록을 불러오지 못했어요.",
              }),
            );
        });
    refresh();
    const stop = watchRecords("creative-media", refresh);
    return () => {
      live = false;
      stop();
    };
  }, [thread]);
  const allowed = new Set(ids);
  const rows = uniqueMedia(
    [...conversation, ...registered].filter(
      (v) =>
        v.org &&
        organizations.includes(v.org) &&
        (!thread || v.sessionId === thread) &&
        (!v.sessionId || allowed.has(v.sessionId)) &&
        (!kind || v.kind === kind) &&
        v.name.toLowerCase().includes(search.toLowerCase()),
    ),
  );
  return (
    <>
      <ErrorLine>{error}</ErrorLine>
      {rows.length > 0 && (
        <ul aria-label={t("Results shared in chats", "대화에서 공유한 결과")}>
          {rows.slice(0, limit).map((item) => (
            <li key={`${item.projectId}:${item.id}`}>
              <MediaPreviewButton item={item}>{item.name}</MediaPreviewButton>
            </li>
          ))}
        </ul>
      )}
      {rows.length > limit && (
        <Button variant="ghost" onClick={() => more((n) => n + 48)}>
          {t("Show more", "더 보기")}
        </Button>
      )}
    </>
  );
}
