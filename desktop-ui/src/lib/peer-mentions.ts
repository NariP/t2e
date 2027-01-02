import { useEffect, useState } from "react";
import type { Outgoing } from "../components/remote-outgoing-message";
import { matchMentionTargets, peerLabels } from "./bot-mentions";
import type { PeerMentionRow } from "./bot-mentions";
import { type BotRow, mentionOf } from "./bots";
import { shouldRouteInlineMeeting } from "./meeting-routing";
import { signals } from "./signals";
import { tagRanges } from "./skill-tags";
import type { Text } from "./translation";
import type { Workspace } from "./workspace";
import { call } from "./workspace";

const noPeers: PeerMentionRow[] = [];
export function usePeerMentions(org?: string, projectId?: string) {
  const [revision, refresh] = useState(0);
  const reload = () => refresh((value) => value + 1);
  signals.connectorsChange.useOn(reload);
  signals.addonsChange.useOn(reload);
  const [result, setResult] = useState<{
    revision: number;
    org: string;
    projectId?: string;
    rows: PeerMentionRow[];
  }>();
  useEffect(() => {
    if (!org) return;
    let live = true;
    void call("list_peers", { org, projectId })
      .then((rows) => {
        if (live) setResult({ revision, org, projectId, rows: Array.isArray(rows) ? rows : [] });
      })
      .catch(() => {
        if (live) setResult(undefined);
      });
    return () => {
      live = false;
    };
  }, [org, projectId, revision]);
  return result?.revision === revision && result.org === org && result.projectId === projectId
    ? result.rows
    : noPeers;
}

export function phoneMentions(
  bots: readonly BotRow[],
  peers: PeerMentionRow[],
  prompt: string,
  org: string,
  projectId: string | undefined,
  t: Text,
) {
  const targets = matchMentionTargets(bots, peers, prompt, { org, projectId });
  const items = [
    ...targets.bots.map((b) => ({
      key: b.id,
      group: t("Bots", "봇"),
      kind: t("Bot", "봇"),
      name: mentionOf(b.name),
      description: b.responsibility,
      insert: mentionOf(b.name),
    })),
    ...targets.peers.map((p) => ({
      key: `peer:${p.id}`,
      ...peerLabels(t),
      name: p.displayName || p.name,
      description: p.description || mentionOf(p.name),
      insert: mentionOf(p.name),
    })),
  ];
  const tags = tagRanges(
    prompt,
    [],
    [...bots, ...peers].map((row) => mentionOf(row.name)),
  );
  const inputProps = {
    "aria-controls": undefined,
    "aria-expanded": !!items.length,
    "aria-autocomplete": "list" as const,
    "aria-activedescendant": undefined,
  };
  return {
    items,
    slash: { tags, inputProps, onKeyDown: () => false },
    pick: (index: number) =>
      `${prompt.slice(0, prompt.lastIndexOf("@"))}${items[index]?.insert ?? ""} `,
  };
}

export async function phoneMeeting(item: Outgoing, data: Workspace, peers: PeerMentionRow[]) {
  const space = data.projects.find((p) => p.id === item.projectId);
  const { prompt, clientMessageId, sessionId, provider, model } = item;
  if (
    !space ||
    !shouldRouteInlineMeeting({
      spaceKind: space.assistant ? "today" : "project",
      text: prompt,
      bots: data.bots ?? [],
      peers,
      org: space.org,
      projectId: space.assistant ? undefined : space.id,
      hasAttachments: !!item.files.length,
      isFollowup: !!item.delivery,
      disabled: data.sessions.some((s) => s.id === sessionId && s.kind === "bot-chat"),
    })
  )
    return "";
  const result = await call("today_council", {
    prompt,
    clientMessageId,
    org: space.org,
    spaceId: space.assistant ? "today" : space.id,
    sessionId,
    provider,
    model,
    peers,
  });
  return result.council ? result.sessionId || sessionId : "";
}

export async function projectMeeting(
  message: { clientMessageId: string; provider: string; prompt: string; sessionId: string | null },
  options: Omit<Parameters<typeof shouldRouteInlineMeeting>[0], "spaceKind" | "text"> & {
    model?: string | null;
  },
) {
  if (!shouldRouteInlineMeeting({ ...options, spaceKind: "project", text: message.prompt }))
    return "";
  const { org, projectId, peers, model } = options;
  const result = await call("today_council", { ...message, org, spaceId: projectId, peers, model });
  return result.council ? result.sessionId : "";
}
