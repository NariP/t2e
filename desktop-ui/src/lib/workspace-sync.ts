import type { BotRow, Suggestion } from "./bots";
import { textError } from "./translation.ts";
import type { Session, Workspace } from "./workspace";
export type SyncRequest = {
  epoch?: string;
  since?: number;
  details: Record<string, number | null>;
  botsRevision?: number;
  order?: string;
};
export type SyncResponse = {
  epoch: string;
  revision: number;
  reset: boolean;
  memoryRevision?: number;
  orderKey?: string;
  order?: { projects: string[]; sessions: string[] };
  projects: Workspace["projects"];
  sessions: Session[];
  details: {
    id: string;
    reset: boolean;
    metadata: Omit<Session, "settingsHistory"> & { settingsHistory?: Session["settingsHistory"] };
    messageCount: number;
    messages: { index: number; message: Session["messages"][number] }[];
  }[];
  botsRevision?: number;
  bots?: BotRow[];
  suggestions?: Suggestion[];
};
const empty = (): Workspace => ({ projects: [], sessions: [] });
type Activity = Session["activities"][number];
const sameActivity = (a: Activity, b: Activity) => a.text === b.text && a.detail === b.detail;
const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
function keep<T>(prev: T[] | undefined, next: T[], same: (a: T, b: T) => boolean): T[] {
  return prev &&
    prev.length === next.length &&
    next.every((v, i) => {
      const old = prev[i];
      return old !== undefined && same(old, v);
    })
    ? prev
    : next;
}
function stable(prev: Session | undefined, next: Session): Session {
  if (!prev) return next;
  return {
    ...next,
    ...(next.usage !== undefined
      ? {
          usage:
            prev.usage !== undefined && sameJson(prev.usage, next.usage) ? prev.usage : next.usage,
        }
      : {}),
    activities: keep(prev.activities, next.activities, sameActivity),
    approvals: keep(prev.approvals, next.approvals, sameJson),
    ...(next.decisions ? { decisions: keep(prev.decisions, next.decisions, sameJson) } : {}),
    settingsHistory: keep(prev.settingsHistory, next.settingsHistory, sameJson),
  };
}
function ordered<T extends { id: string }>(old: T[], ids: string[], rows: Map<string, T>): T[] {
  const next = ids.map((id) => rows.get(id)).filter((v): v is T => !!v);
  return next.length === old.length && next.every((v, i) => v === old[i]) ? old : next;
}
export function createWorkspaceSync(fetch: (request: SyncRequest) => Promise<SyncResponse>) {
  let data = empty();
  let epoch: string | undefined;
  let revision: number | undefined;
  let botsRevision: number | undefined;
  let bots: BotRow[] = [];
  let suggestions: Suggestion[] = [];
  let projects = new Map<string, Workspace["projects"][number]>();
  let summaries = new Map<string, Session>();
  let details = new Map<string, Session>();
  let cursors = new Map<string, number>();
  const recent = new Map<string, number>();
  let access = 0;
  const weights = new WeakMap<Session["messages"], number>();
  function weight(s: Session) {
    let n = weights.get(s.messages);
    if (n === undefined) {
      n = s.messages.reduce((sum, m) => sum + m.text.length + 256, 0);
      weights.set(s.messages, n);
    }
    return (
      n +
      (s.context?.length ?? 0) +
      (s.activities ?? []).reduce((sum, a) => sum + a.detail.length + 256, 0)
    );
  }
  let wanted: string[] = [];
  let pending: Promise<Workspace> | undefined;
  let order: { projects: string[]; sessions: string[] } = { projects: [], sessions: [] };
  let orderKey: string | undefined;
  async function sync() {
    for (;;) {
      const selected = [...wanted];
      const response = await fetch({
        epoch,
        since: revision,
        botsRevision,
        order: orderKey,
        details: Object.fromEntries(selected.map((id) => [id, cursors.get(id) ?? null])),
      });
      if (response.order) {
        order = response.order;
        orderKey = response.orderKey;
      }
      if (response.reset) {
        projects = new Map();
        summaries = new Map();
        details = new Map();
        cursors = new Map();
        recent.clear();
      }
      for (const p of response.projects) projects.set(p.id, p);
      for (const s of response.sessions) summaries.set(s.id, stable(summaries.get(s.id), s));
      for (const patch of response.details) {
        const old = details.get(patch.id);
        if (!patch.reset && !old)
          throw textError((t) =>
            t("The chat history needs to be loaded again.", "대화 기록을 다시 불러와야 해요."),
          );
        let messages = patch.reset || !old ? [] : old.messages;
        if (patch.reset || patch.messages.length || messages.length !== patch.messageCount) {
          messages = messages.slice(0, patch.messageCount);
          for (const { index, message } of patch.messages) {
            if (index < 0 || index >= patch.messageCount)
              throw textError((t) => t("Chat update range error.", "대화 갱신 범위 오류"));
            messages[index] = message;
          }
          if (messages.length !== patch.messageCount || Array.from(messages).some((m) => !m))
            throw textError((t) =>
              t("Part of the chat history is missing.", "대화 기록 일부가 누락됐어요."),
            );
        }
        details.set(
          patch.id,
          stable(old, {
            ...patch.metadata,
            settingsHistory: patch.metadata.settingsHistory ?? old?.settingsHistory ?? [],
            decisions: patch.metadata.decisions ?? old?.decisions ?? [],
            messages,
            summaryOnly: false,
          }),
        );
      }
      const live = new Set(order.sessions);
      const evict = (id: string) => {
        details.delete(id);
        cursors.delete(id);
        recent.delete(id);
      };
      for (const id of details.keys()) if (!live.has(id)) evict(id);
      for (const id of selected) if (details.has(id)) recent.set(id, ++access);
      let retained = 0;
      let characters = 0;
      for (const id of [...details.keys()]
        .filter((id) => !wanted.includes(id))
        .sort((a, b) => (recent.get(b) || 0) - (recent.get(a) || 0))) {
        const kept = details.get(id);
        if (!kept) continue;
        const size = weight(kept);
        if (retained >= 6 || characters + size > 2_000_000) evict(id);
        else {
          retained++;
          characters += size;
        }
      }
      for (const id of selected) if (details.has(id)) cursors.set(id, response.revision);
      const prune = <T>(map: Map<string, T>, ids: string[]) => {
        const keep = new Set(ids);
        for (const id of map.keys()) if (!keep.has(id)) map.delete(id);
      };
      prune(projects, order.projects);
      prune(summaries, order.sessions);
      const sessions = new Map(summaries);
      for (const [id, s] of details) {
        const summary = summaries.get(id);
        if (!selected.includes(id) && response.sessions.some((row) => row.id === id) && summary) {
          const cached = {
            ...s,
            ...summary,
            messages: s.messages,
            settingsHistory: s.settingsHistory,
            context: s.context,
            summaryOnly: false,
          };
          details.set(id, cached);
          sessions.set(id, cached);
        } else sessions.set(id, s);
      }
      if (Array.isArray(response.bots)) {
        const prior = new Map(bots.map((row) => [row.id, row]));
        const merged = response.bots.map((row) => {
          const old = prior.get(row.id);
          return old && sameJson(old, row) ? old : row;
        });
        bots = keep(bots, merged, Object.is);
      }
      if (Array.isArray(response.suggestions))
        suggestions = keep(suggestions, response.suggestions, sameJson);
      const next = {
        projects: ordered(data.projects, order.projects, projects),
        sessions: ordered(data.sessions, order.sessions, sessions),
        memoryRevision: response.memoryRevision ?? data.memoryRevision,
        bots,
        suggestions,
        botsRevision: response.botsRevision ?? botsRevision,
      };
      if (
        next.projects !== data.projects ||
        next.sessions !== data.sessions ||
        next.memoryRevision !== data.memoryRevision ||
        next.bots !== data.bots ||
        next.suggestions !== data.suggestions ||
        next.botsRevision !== data.botsRevision
      )
        data = next;
      epoch = response.epoch;
      revision = response.revision;
      if (response.botsRevision !== undefined) botsRevision = response.botsRevision;
      if (selected.join("\0") === wanted.join("\0")) return data;
    }
  }
  return {
    read(ids: string[] = []) {
      wanted = [...new Set(ids)].sort();
      if (!pending)
        pending = sync().finally(() => {
          pending = undefined;
        });
      return pending;
    },
    getSnapshot: () => data,
    isLoaded: () => revision !== undefined,
  };
}
