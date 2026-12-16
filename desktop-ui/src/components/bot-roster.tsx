import { botOrg, groupByOrg } from "@/lib/bot-org";
import {
  type BotRow,
  type BotState,
  botAlerts,
  botState,
  needsAttention,
  refreshBots,
  relativeTime,
  unseenAlerts,
  useBotSeen,
  useBotView,
  useBots,
  useBotsSessions,
  useSuggestions,
  useSyncedProjects,
} from "@/lib/bots";
import { useInbox } from "@/lib/inbox-store";
import { useOrganizations } from "@/lib/orgs";
import { useDragReorder } from "@/lib/use-drag-reorder";
import { call, nativeWorkspace } from "@/lib/workspace";
import { Plus, Settings2 } from "lucide-react";
import { useMemo, useState } from "react";
import { BotAvatar, normalizeAvatar } from "./bot-avatar";
import { SideNavigator } from "./side-navigator";
import { Button } from "./ui/button";
import { Pressable } from "./ui/rows";
import { MenuButton } from "./ui/rows";
import { SidebarTooltip } from "./ui/sidebar-tooltip";
import "./bots.css";
type Row = {
  bot: BotRow;
  org: string;
  state: BotState;
  suggestions: number;
  suggestionAt?: string;
};
const moodText: Record<string, string> = {
  wait: "결정 대기",
  fail: "실패",
  work: "작업 중",
  done: "방금 끝냄",
  think: "생각 중",
  paused: "멈춤",
  idle: "대기",
};
const byOrder = (a: BotRow, b: BotRow) =>
  (a.order ?? 1e9) - (b.order ?? 1e9) ||
  (a.createdAt || "").localeCompare(b.createdAt || "") ||
  a.id.localeCompare(b.id);
export function useRosterRows() {
  const bots = useBots();
  const suggestions = useSuggestions();
  const projects = useSyncedProjects();
  const sessions = useBotsSessions();
  return useMemo(() => {
    const open = suggestions.filter((s) => s.status === "new");
    const rows: Row[] = bots
      .filter((b) => b.status === "active" || b.status === "paused")
      .slice()
      .sort(byOrder)
      .map((bot) => {
        const mine = open.filter((s) => s.botId === bot.id);
        return {
          bot,
          org: botOrg(bot, projects),
          state: botState(bot, sessions),
          suggestions: mine.length,
          suggestionAt: mine
            .map((s) => s.createdAt)
            .sort()
            .at(-1),
        };
      });
    return { rows };
  }, [bots, suggestions, sessions, projects]);
}
function useWaitingRows(rows: Row[]) {
  const seen = useBotSeen();
  return useMemo(() => rows.filter((r) => needsAttention(r, seen[r.bot.id])), [rows, seen]);
}
export function BotLiveAvatar({ bot, size, label }: { bot: BotRow; size: number; label?: string }) {
  const data = useBotView(bot.id);
  const all = useSuggestions();
  const { state: inbox } = useInbox("all");
  const seen = useBotSeen()[bot.id];
  const state = useMemo(() => botState(bot, data.sessions), [bot, data.sessions]);
  const mine = useMemo(
    () => all.filter((s) => s.status === "new" && s.botId === bot.id),
    [all, bot.id],
  );
  const suggestion = needsAttention(
    {
      state: { ...state, waiting: undefined },
      suggestions: mine.length,
      suggestionAt: mine
        .map((s) => s.createdAt)
        .sort()
        .at(-1),
    },
    seen,
  );
  const alerts = unseenAlerts(botAlerts(bot, inbox.items), seen).length;
  return (
    <BotAvatar
      spec={normalizeAvatar(bot.avatar, bot.id)}
      mood={state.mood}
      size={size}
      idleMinutes={state.idleMinutes}
      waitingMinutes={state.waitingMinutes}
      suggestion={suggestion}
      alerts={alerts}
      label={label}
    />
  );
}
function getRosterLine(
  alerts: ReturnType<typeof botAlerts>,
  state: BotState,
  suggestions: number,
  waiting?: boolean,
) {
  const first = alerts[0];
  if (first) return `새 알림 ${alerts.length} · ${first.title}`;
  const shouldShowSuggestion = waiting && !state.waiting && suggestions;
  return shouldShowSuggestion ? `제안 ${suggestions}개가 있어요` : state.line;
}
function getRailLabel({ bot, state }: Row, alerts: number) {
  if (alerts) return `${bot.name} · 새 알림 ${alerts}`;
  const mood = bot.status === "paused" ? "일시정지" : moodText[state.mood];
  const time = state.at ? ` · ${relativeTime(state.at)}` : "";
  return `${bot.name} · ${mood}${time}`;
}

function RosterRow({
  row: { bot, state, suggestions },
  waiting,
  selected,
  onOpen,
  drag,
}: {
  row: Row;
  waiting?: boolean;
  selected?: boolean;
  onOpen: (id: string) => void;
  drag?: ReturnType<ReturnType<typeof useDragReorder>["bind"]>;
}) {
  const { state: inbox } = useInbox("all");
  const alerts = botAlerts(bot, inbox.items);
  const line = getRosterLine(alerts, state, suggestions, waiting);
  const rowClass = `bot-roster-row ${selected ? "selected" : ""} ${waiting ? "is-waiting" : ""} ${bot.status === "paused" ? "paused" : ""} ${drag ? "draggable" : ""}`;
  return (
    <MenuButton
      size="lg"
      type="button"
      {...drag}
      className={rowClass}
      aria-current={selected ? "page" : undefined}
      onClick={() => onOpen(bot.id)}
    >
      <BotLiveAvatar bot={bot} size={28} />
      <span className="bot-roster-text">
        <span className="bot-roster-name">
          <strong>{bot.name}</strong>
          {state.at && <time>{relativeTime(state.at)}</time>}
        </span>
        <span className="bot-roster-line">{line}</span>
      </span>
    </MenuButton>
  );
}
export function BotRoster({
  selected,
  onOpen,
  create = true,
}: { selected?: string; onOpen: (id: string) => void; create?: boolean }) {
  const { rows: base } = useRosterRows();
  const waiting = useWaitingRows(base);
  const [local, setLocal] = useState<string[] | null>(null);
  const rows = local
    ? local
        .map((id) => base.find((r) => r.bot.id === id))
        .filter((r): r is Row => !!r)
        .concat(base.filter((r) => !local.includes(r.bot.id)))
    : base;
  const order = base.map((r) => r.bot.id).join(",");
  const [seenOrder, setSeenOrder] = useState(order);
  if (seenOrder !== order) {
    setSeenOrder(order);
    setLocal(null);
  }
  const reorderable = !!nativeWorkspace && rows.length > 1;
  const groups = groupByOrg(rows, (r) => r.org, useOrganizations());
  const commit = (org: string, next: string[]) => {
    const all = groups.flatMap((g) => (g.id === org ? next : g.rows.map((r) => r.bot.id)));
    setLocal(all);
    void call("bot_control", { projectId: "", operation: "reorder", input: { org, ids: next } })
      .then(refreshBots)
      .catch(() => setLocal(null));
  };
  return (
    <div className="bot-roster">
      <section aria-label="봇">
        <h3>
          봇
          {!!waiting.length && (
            <span className="bot-roster-waiting-count" title="나를 기다리는 봇">
              {waiting.length}
            </span>
          )}
        </h3>
        {groups.map((g) => (
          <RosterGroup
            key={g.id}
            label={g.label}
            rows={g.rows}
            waiting={waiting}
            selected={selected}
            onOpen={onOpen}
            reorderable={reorderable}
            onCommit={(next) => commit(g.id, next)}
          />
        ))}
        {create && (
          <Button variant="ghost" size="xs" type="button" onClick={() => onOpen("")}>
            <Plus size={14} />
            <span>봇 만들기</span>
          </Button>
        )}
      </section>
    </div>
  );
}
function RosterGroup({
  label,
  rows,
  waiting,
  selected,
  onOpen,
  reorderable,
  onCommit,
}: {
  label: string;
  rows: Row[];
  waiting: Row[];
  selected?: string;
  onOpen: (id: string) => void;
  reorderable: boolean;
  onCommit: (next: string[]) => void;
}) {
  const { bind, dragging } = useDragReorder(
    rows.map((r) => r.bot.id),
    onCommit,
  );
  return (
    <fieldset
      data-block="div"
      className={`bot-roster-group ${dragging ? "is-dragging" : ""}`}
      aria-label={label}
    >
      <h4>{label}</h4>
      {rows.map((r) => (
        <RosterRow
          key={r.bot.id}
          row={r}
          waiting={waiting.includes(r)}
          selected={selected === r.bot.id}
          onOpen={onOpen}
          drag={reorderable && rows.length > 1 ? bind(r.bot.id) : undefined}
        />
      ))}
    </fieldset>
  );
}
export function RailBots({
  selected,
  onOpen,
}: { selected?: string; onOpen: (id: string) => void }) {
  const { rows } = useRosterRows();
  const waiting = useWaitingRows(rows);
  const seen = useBotSeen();
  const { state: inbox } = useInbox("all");
  if (!rows.length) return null;
  const alertsOf = (bot: BotRow) => unseenAlerts(botAlerts(bot, inbox.items), seen[bot.id]).length;
  const groups = groupByOrg(rows, (r) => r.org);
  const shown = groups.flatMap((g) => g.rows.slice(0, 1));
  const rest = groups.flatMap((g) => g.rows.slice(1));
  const restNeeds = rest.some((r) => waiting.includes(r) || alertsOf(r.bot) > 0);
  return (
    <fieldset data-block="div" className="rail-bots" aria-label="봇">
      {shown.map((row) => {
        const { bot, state } = row;
        const alerts = alertsOf(bot);
        const label = getRailLabel(row, alerts);
        return (
          <SidebarTooltip key={bot.id} label={label}>
            <Pressable
              type="button"
              className={`rail-bot ${selected === bot.id ? "selected" : ""}`}
              aria-label={`${label}. ${state.line}`}
              onClick={() => onOpen(bot.id)}
            >
              <BotLiveAvatar bot={bot} size={26} />
              {alerts > 0 ? (
                <span className="rail-bot-count" aria-hidden="true">
                  {alerts > 9 ? "9+" : alerts}
                </span>
              ) : (
                waiting.includes(row) && <span className="rail-bot-dot" aria-hidden="true" />
              )}
            </Pressable>
          </SidebarTooltip>
        );
      })}
      {rest.length > 0 && (
        <SidebarTooltip label={`봇 ${rest.length}개 더: ${rest.map((r) => r.bot.name).join(", ")}`}>
          <Pressable
            type="button"
            className="rail-bot rail-bot-more"
            aria-label={`봇 ${rest.length}개 더 보기`}
            onClick={() => onOpen("")}
          >
            <span className="rail-bot-more-chip">+{rest.length}</span>
            {restNeeds && <span className="rail-bot-dot" aria-hidden="true" />}
          </Pressable>
        </SidebarTooltip>
      )}
    </fieldset>
  );
}
export function BotNavigator({
  selected,
  managing,
  proposed,
  onOpen,
  onManage,
  onCreate,
}: {
  selected?: string;
  managing: boolean;
  proposed: number;
  onOpen: (id: string) => void;
  onManage: () => void;
  onCreate?: () => void;
}) {
  return (
    <SideNavigator
      title="봇"
      label="봇 목록"
      storageKey="t2e.bot-nav.collapsed"
      className="bot-navigator"
      actions={
        <>
          {onCreate && (
            <Button
              variant="ghost"
              size="icon-sm"
              type="button"
              aria-label="봇 만들기"
              title="오늘 대화에서 봇 만들기"
              onClick={onCreate}
            >
              <Plus size={15} />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            type="button"
            aria-label="봇 관리"
            title="봇 관리"
            aria-pressed={managing}
            onClick={onManage}
          >
            <Settings2 size={15} />
          </Button>
        </>
      }
    >
      <div className="bot-navigator-body">
        <BotRoster
          selected={managing ? undefined : selected}
          create={false}
          onOpen={(id) => (id ? onOpen(id) : onCreate?.())}
        />
        {proposed > 0 && (
          <Button
            variant="outline"
            size="xs"
            type="button"
            className="bot-navigator-proposed"
            onClick={onManage}
          >
            제안된 봇 {proposed}개
          </Button>
        )}
      </div>
    </SideNavigator>
  );
}
