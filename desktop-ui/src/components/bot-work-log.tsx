import { useText } from "@/features/organizations/language";
import { type BotLogEntry, type BotLogPage, logSourceLabel } from "@/lib/bot-memory";
import { call } from "@/lib/workspace";
import { useEffect, useState } from "react";
import { ErrorLine } from "./ui/error-line";
import { Input } from "./ui/input";

export type BotLogLoader = (botId: string, query: string) => Promise<BotLogPage>;

export const loadBotLog: BotLogLoader = (botId, query) =>
  call("bot_control", {
    projectId: "",
    operation: "log",
    input: { id: botId, query: query.trim() || undefined },
  });

type LogState =
  | { kind: "loading" }
  | { kind: "failed"; error: unknown }
  | { kind: "ready"; entries: BotLogEntry[] };

function useBotLog(botId: string, query: string, load: BotLogLoader): LogState {
  const [state, setState] = useState<LogState>({ kind: "loading" });
  useEffect(() => {
    let live = true;
    load(botId, query)
      .then((page) => {
        if (live) setState({ kind: "ready", entries: page.entries });
      })
      .catch((error: unknown) => {
        if (live) setState({ kind: "failed", error });
      });
    return () => {
      live = false;
    };
  }, [botId, query, load]);
  return state;
}

function LogList({ entries }: { entries: BotLogEntry[] }) {
  const t = useText();
  return (
    <ul className="flex flex-col gap-1.5 text-sm" aria-label={t("Work journal", "작업 일지")}>
      {entries.map((entry) => (
        <li key={entry.key} className="flex flex-col">
          <span>{entry.title}</span>
          <small className="text-muted-foreground">
            {entry.date} · {logSourceLabel(t, entry.source)}
          </small>
        </li>
      ))}
    </ul>
  );
}

function LogBody({ state, searching }: { state: LogState; searching: boolean }) {
  const t = useText();
  switch (state.kind) {
    case "loading":
      return (
        <p className="text-sm text-muted-foreground">
          {t("Loading the work journal…", "작업 일지를 불러오는 중이에요.")}
        </p>
      );
    case "failed":
      return (
        <ErrorLine
          error={state.error}
          failed={{ en: "Could not load the work journal.", ko: "작업 일지를 불러오지 못했어요." }}
        />
      );
    case "ready":
      if (state.entries.length) return <LogList entries={state.entries} />;
      return (
        <p className="text-sm text-muted-foreground">
          {searching
            ? t("No matching records.", "찾는 기록이 없어요.")
            : t("No work journal yet.", "아직 작업 일지가 없어요.")}
        </p>
      );
  }
}

export function BotWorkLog({ botId, load = loadBotLog }: { botId: string; load?: BotLogLoader }) {
  const t = useText();
  const [query, setQuery] = useState("");
  const state = useBotLog(botId, query, load);
  return (
    <div className="flex flex-col gap-2">
      <Input
        type="search"
        size="sm"
        aria-label={t("Search the work journal", "작업 일지 검색")}
        placeholder={t("Find by title or content", "제목·내용으로 찾기")}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <LogBody state={state} searching={query.trim() !== ""} />
    </div>
  );
}
