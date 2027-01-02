import { useText } from "@/features/organizations/language";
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
import { proposedBotsLabel, rosterLine } from "./bot-roster-policy";
import { moreBotsLabels, railBotLabel } from "./rail-bot-label";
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
const byOrder = (a: BotRow, b: BotRow) =>
  (a.order ?? 1e9) - (b.order ?? 1e9) ||
  (a.createdAt || "").localeCompare(b.createdAt || "") ||
  a.id.localeCompare(b.id);
export function useRosterRows() {
  const t = useText();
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
          state: botState(bot, sessions, t),
          suggestions: mine.length,
          suggestionAt: mine
            .map((s) => s.createdAt)
            .sort()
            .at(-1),
        };
      });
    return { rows };
  }, [bots, suggestions, sessions, projects, t]);
}
function useWaitingRows(rows: Row[]) {
  const seen = useBotSeen();
  return useMemo(() => rows.filter((r) => needsAttention(r, seen[r.bot.id])), [rows, seen]);
}
export function BotLiveAvatar({ bot, size, label }: { bot: BotRow; size: number; label?: string }) {
  const t = useText();
  const data = useBotView(bot.id);
  const all = useSuggestions();
  const { state: inbox } = useInbox("all");
  const seen = useBotSeen()[bot.id];
  const state = useMemo(() => botState(bot, data.sessions, t), [bot, data.sessions, t]);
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
  const t = useText();
  const { state: inbox } = useInbox("all");
  const alerts = botAlerts(bot, inbox.items);
  const line = rosterLine(t, {
    alerts: alerts.length,
    firstTitle: alerts[0]?.title,
    suggestions,
    showSuggestion: !!(waiting && !state.waiting && suggestions),
    line: state.line,
  });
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
          {state.at && <time>{relativeTime(t, state.at)}</time>}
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
  const t = useText();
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
  const groups = groupByOrg(rows, (r) => r.org, t, useOrganizations());
  const commit = (org: string, next: string[]) => {
    const all = groups.flatMap((g) => (g.id === org ? next : g.rows.map((r) => r.bot.id)));
    setLocal(all);
    void call("bot_control", { projectId: "", operation: "reorder", input: { org, ids: next } })
      .then(refreshBots)
      .catch(() => setLocal(null));
  };
  return (
    <div className="bot-roster">
      <section className="bot-roster-section" aria-label={t("Bots", "봇")}>
        <h3>
          {t("Bots", "봇")}
          {!!waiting.length && (
            <span
              className="bot-roster-waiting-count"
              title={t("Bots waiting for you", "나를 기다리는 봇")}
            >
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
            <span>{t("Create bot", "봇 만들기")}</span>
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
  const t = useText();
  const { rows } = useRosterRows();
  const waiting = useWaitingRows(rows);
  const seen = useBotSeen();
  const { state: inbox } = useInbox("all");
  if (!rows.length) return null;
  const alertsOf = (bot: BotRow) => unseenAlerts(botAlerts(bot, inbox.items), seen[bot.id]).length;
  const groups = groupByOrg(rows, (r) => r.org, t);
  const shown = groups.flatMap((g) => g.rows.slice(0, 1));
  const rest = groups.flatMap((g) => g.rows.slice(1));
  const restNeeds = rest.some((r) => waiting.includes(r) || alertsOf(r.bot) > 0);
  const more = moreBotsLabels(
    t,
    rest.map((r) => r.bot.name),
  );
  return (
    <fieldset data-block="div" className="rail-bots" aria-label={t("Bots", "봇")}>
      {shown.map((row) => {
        const { bot, state } = row;
        const alerts = alertsOf(bot);
        const label = railBotLabel(t, bot, state, alerts);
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
        <SidebarTooltip label={more.tooltip}>
          <Pressable
            type="button"
            className="rail-bot rail-bot-more"
            aria-label={more.button}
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
  const t = useText();
  return (
    <SideNavigator
      title={t("Bots", "봇")}
      label={t("Bot list", "봇 목록")}
      storageKey="t2e.bot-nav.collapsed"
      className="bot-navigator"
      actions={
        <>
          {onCreate && (
            <Button
              variant="ghost"
              size="icon-sm"
              type="button"
              aria-label={t("Create bot", "봇 만들기")}
              title={t("Create a bot from the Today chat", "오늘 대화에서 봇 만들기")}
              onClick={onCreate}
            >
              <Plus />
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            type="button"
            aria-label={t("Manage bots", "봇 관리")}
            title={t("Manage bots", "봇 관리")}
            aria-pressed={managing}
            onClick={onManage}
          >
            <Settings2 />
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
            {proposedBotsLabel(t, proposed)}
          </Button>
        )}
      </div>
    </SideNavigator>
  );
}
