import { invoke } from "@tauri-apps/api/core";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
import { visibleResource } from "../organizations/preferences";
import { usePrivacy } from "../organizations/preferences-store";
import { useDirectory } from "../organizations/store";
import Workers from "./Workers";
import { useJobUpdates } from "./useJobUpdates";

type Entry = {
  org?: string;
  spaceId?: string;
  id: string;
  thread: string;
  title: string;
  kind: string;
  lane: string | null;
  runner: string | null;
  state: string;
  queuedAt?: number | null;
  stalled: boolean;
};
type Choice = { id: string; title: string; space: string; spaceId?: string };
type Snapshot = { jobs: Entry[]; stallMinutes: number };
const call = <T,>(action: Record<string, unknown>) => invoke<T>("jobs_control", { action });

export default function JobsPanel({ language }: { language: "en" | "ko" }) {
  const t = (en: string, ko: string) => (language === "ko" ? ko : en);
  const { directory } = useDirectory();
  const privacy = usePrivacy();
  const [s, set] = useState<Snapshot | null>(null);
  const [choices, change] = useState<Choice[]>([]);
  const [org, setOrg] = useState<string>();
  const organization = org ?? directory?.current ?? "";
  const [thread, select] = useState("");
  const [target, to] = useState("");
  const [mode, kind] = useState("timer");
  const [minutes, duration] = useState("5");
  const [stall, edit] = useState("30");
  const [error, report] = useState("");
  const [busy, work] = useState(false);
  const version = useRef(0);
  const refresh = useCallback(async () => {
    const active = ++version.current;
    try {
      const snapshot = await call<Snapshot>({ kind: "status" });
      if (active === version.current) {
        set(snapshot);
        edit(String(snapshot.stallMinutes));
      }
    } catch (e) {
      if (active === version.current) report(String(e));
    }
  }, []);
  useJobUpdates(() => {
    void refresh();
  });
  useEffect(() => {
    void refresh();
    return () => {
      ++version.current;
    };
  }, [refresh]);
  useEffect(() => {
    let active = true;
    change([]);
    select("");
    to("");
    if (organization)
      void call<Choice[]>({ kind: "conversations", organization })
        .then((rows) => {
          if (active)
            change(rows.filter((row) => visibleResource(privacy, organization, row.spaceId)));
        })
        .catch((e) => {
          if (active) report(String(e));
        });
    return () => {
      active = false;
    };
  }, [organization, privacy]);
  async function action(data: Record<string, unknown>) {
    if (busy) return;
    work(true);
    report("");
    await attempt(
      async () => {
        set(await call<Snapshot>(data));
      },
      async (e) => {
        report(String(e));
      },
      async () => {
        work(false);
      },
    );
  }
  function watch(e: FormEvent) {
    e.preventDefault();
    const limit = Number(minutes);
    if (mode === "timer")
      void action({
        kind: "watch",
        thread,
        minutes: limit,
        target: { kind: "timer", at: Math.floor(Date.now() / 1000) + limit * 60 },
      });
    else
      void action({
        kind: "watch",
        thread,
        minutes: limit,
        target: { kind: "conversation", id: target },
      });
  }
  const visible =
    s?.jobs.filter(
      (j) =>
        visibleResource(privacy, j.org, j.spaceId) &&
        (!organization || choices.some((c) => c.id === j.thread)),
    ) ?? [];
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Execution queue", "실행 대기열")}</CardTitle>
      </CardHeader>
      <CardContent>
        {error && <p role="alert">{error}</p>}
        <Label>
          {t("Organization", "조직")}
          <Select value={organization} onChange={(e) => setOrg(e.target.value)}>
            <option value="">{t("All", "전체")}</option>
            {directory?.organizations.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </Select>
        </Label>
        <ul>
          {visible.map((j) => (
            <li key={j.id}>
              {j.title} · {j.runner} · {j.lane ?? j.kind} · {j.state}{" "}
              {j.queuedAt != null && (
                <time dateTime={new Date(j.queuedAt * 1000).toISOString()}>
                  {t("Queued", "등록")} {new Date(j.queuedAt * 1000).toLocaleTimeString()}
                </time>
              )}
              {j.stalled && t("Stalled", "멈춤 경고")}
              {(j.state === "waiting" || j.state === "queued") && (
                <Button
                  disabled={busy}
                  variant="ghost"
                  onClick={() => action({ kind: "cancel", id: j.id })}
                >
                  {t("Cancel", "취소")}
                </Button>
              )}
            </li>
          ))}
        </ul>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void action({ kind: "stall", minutes: Number(stall) });
          }}
        >
          <Label>
            {t("Stall warning (minutes)", "멈춤 경고 시간(분)")}
            <Input
              required
              type="number"
              min={1}
              max={1440}
              value={stall}
              onChange={(e) => edit(e.target.value)}
            />
          </Label>
          <Button disabled={busy} type="submit">
            {t("Save warning time", "경고 시간 저장")}
          </Button>
        </form>
        <form onSubmit={watch}>
          <h2>{t("Wake a conversation", "대화 깨우기")}</h2>
          <Label>
            {t("Conversation", "대화")}
            <Select required value={thread} onChange={(e) => select(e.target.value)}>
              <option value="">{t("Select a conversation", "대화 선택")}</option>
              {choices.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.space} · {c.title}
                </option>
              ))}
            </Select>
          </Label>
          <Label>
            {t("Wait for", "대기 대상")}
            <Select value={mode} onChange={(e) => kind(e.target.value)}>
              <option value="timer">{t("Time", "시간")}</option>
              <option value="conversation">{t("Another conversation", "다른 대화")}</option>
            </Select>
          </Label>
          {mode === "conversation" && (
            <Label>
              {t("Target", "대상")}
              <Select required value={target} onChange={(e) => to(e.target.value)}>
                <option value="">{t("Select a conversation", "대화 선택")}</option>
                {choices
                  .filter((c) => c.id !== thread)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.space} · {c.title}
                    </option>
                  ))}
              </Select>
            </Label>
          )}
          <Label>
            {t("Wait limit (minutes)", "최대 대기 시간(분)")}
            <Input
              type="number"
              required
              min={1}
              max={720}
              value={minutes}
              onChange={(e) => duration(e.target.value)}
            />
          </Label>
          <Button type="submit" disabled={busy || !thread}>
            {t("Register wait", "대기 등록")}
          </Button>
        </form>
        {organization && (
          <Workers key={organization} organization={organization} language={language} />
        )}
      </CardContent>
    </Card>
  );
}
