import { botWatches, openBotPage, readHandoffs, sessionIndex, useWorkspacePart } from "@/lib/bots";
import type { Notice } from "@/lib/inbox-store";
import { signals } from "@/lib/signals";
import { useState } from "react";
import { BotAvatar, normalizeAvatar } from "./bot-avatar";
import { Pressable } from "./ui/rows";
import "./bots.css";
function ga(name: string) {
  const trimmed = name.trim();
  const c = trimmed.charCodeAt(trimmed.length - 1);
  const hasFinalConsonant = c >= 0xac00 && c <= 0xd7a3 && (c - 0xac00) % 28 !== 0;
  return hasFinalConsonant ? "이" : "가";
}

const noticeStates = {
  busy: { text: "처리 중", mood: "work", className: "is-busy" },
  done: { text: "처리함", mood: "done", className: "is-done" },
  proposed: { text: "제안했어요", mood: "wait", className: "is-proposed" },
  watching: { text: "보고 있어요", mood: "idle", className: "is-watching" },
} as const;

function noticeState(hasHandoff: boolean, busy: boolean, proposed: boolean) {
  if (hasHandoff) return busy ? noticeStates.busy : noticeStates.done;
  return proposed ? noticeStates.proposed : noticeStates.watching;
}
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
  const state = noticeState(!!h, !!busy, proposed);
  const label = `${who} ${state.text}`;
  return (
    <Pressable
      type="button"
      className={`bot-notice-chip ${state.className}`}
      title={`${label} · 눌러서 봇 화면 열기`}
      onClick={() => openBotPage(bot.id)}
    >
      <BotAvatar
        spec={normalizeAvatar(bot.avatar, bot.id)}
        mood={state.mood}
        size={18}
        alerts={h || n.read ? 0 : 1}
      />
      <span>{label}</span>
    </Pressable>
  );
}
