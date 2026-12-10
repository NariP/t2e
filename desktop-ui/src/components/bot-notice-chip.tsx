import { botWatches, openBotPage, readHandoffs, sessionIndex, useWorkspacePart } from "@/lib/bots";
import type { Notice } from "@/lib/inbox-store";
import { signals } from "@/lib/signals";
import { useState } from "react";
import { BotAvatar, normalizeAvatar } from "./bot-avatar";
import { Pressable } from "./ui/rows";
import "./bots.css";
const ga = (name: string) => {
  const c = name.trim().charCodeAt(name.trim().length - 1);
  return c >= 0xac00 && c <= 0xd7a3 ? ((c - 0xac00) % 28 ? "이" : "가") : "가";
};
export function BotNoticeChip({ notice: n }: { notice: Notice }) {
  const bots = useWorkspacePart((d) => d.bots);
  const [handoffs, setHandoffs] = useState(readHandoffs);
  signals.botHandoff.useOn(() => setHandoffs(readHandoffs()));
  const h = handoffs[n.id];
  const chat = useWorkspacePart((d) => (h ? sessionIndex(d.sessions).get(h.sessionId) : undefined));
  const bot =
    (h && bots?.find((b) => b.id === h.botId)) ||
    bots?.find((b) => (b.status === "active" || b.status === "paused") && botWatches(b, n));
  if (!bot) return null;
  const busy = chat && ["running", "queued", "waiting"].includes(chat.status);
  const who = `${bot.name}${ga(bot.name)}`;
  const proposed = !h && !!bot.watchSeen?.includes(n.id);
  const label = h
    ? busy
      ? `${who} 처리 중`
      : `${who} 처리함`
    : proposed
      ? `${who} 제안했어요`
      : `${who} 보고 있어요`;
  const mood = h ? (busy ? "work" : "done") : proposed ? "wait" : "idle";
  return (
    <Pressable
      type="button"
      className={`bot-notice-chip ${h ? (busy ? "is-busy" : "is-done") : proposed ? "is-proposed" : "is-watching"}`}
      title={`${label} · 눌러서 봇 화면 열기`}
      onClick={() => openBotPage(bot.id)}
    >
      <BotAvatar
        spec={normalizeAvatar(bot.avatar, bot.id)}
        mood={mood}
        size={18}
        alerts={h ? 0 : n.read ? 0 : 1}
      />
      <span>{label}</span>
    </Pressable>
  );
}
