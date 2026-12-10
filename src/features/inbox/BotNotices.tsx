import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
import type { Language } from "../onboarding/model";
import { useDirectory } from "../organizations/store";

type Watch = { id: number; name: string; sender: string; subject: string; importantOnly: boolean };
type Match = { id: number; title: string; source: string; sender: string; thread: string | null };
type Source = { id: string; name: string; account: string | null };
export function BotNotices({
  bot,
  org,
  language,
  onOpen,
}: { bot: string; org: string; language: Language; onOpen: (thread: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [sources, setSources] = useState<Source[]>([]);
  const [watches, setWatches] = useState<Watch[]>([]);
  const [notices, setNotices] = useState<Match[]>([]);
  const [source, setSource] = useState("");
  const [sender, setSender] = useState("");
  const [subject, setSubject] = useState("");
  const [important, setImportant] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);
  const { directory } = useDirectory();
  const t = (en: string, ko: string) => (language === "ko" ? ko : en);
  const command = useCallback(
    <T,>(kind: string, body: Record<string, unknown> = {}) =>
      invoke<T>("inbox_action", { request: { kind, organization: org, bot, ...body } }),
    [org, bot],
  );
  const load = useCallback(async () => {
    const id = ++revision.current;
    const items = await command<Match[]>("watched");
    if (id === revision.current) setNotices(items);
    if (editing) {
      const [rules, s] = await Promise.all([
        command<Watch[]>("watches"),
        invoke<Source[]>("inbox_action", { request: { kind: "sources", organization: org } }),
      ]);
      if (id === revision.current) {
        setWatches(rules);
        setSources(s);
      }
    }
  }, [command, org, editing]);
  useEffect(() => {
    const refresh = () => {
      void load().catch((e) => setError(String(e)));
    };
    refresh();
    window.addEventListener("focus", refresh);
    const changed = (e: Event) => {
      if ((e as CustomEvent).detail === org) refresh();
    };
    window.addEventListener("t2e:notice-change", changed);
    const timer = window.setInterval(() => {
      if (!document.hidden) refresh();
    }, 180000);
    return () => {
      revision.current++;
      window.removeEventListener("focus", refresh);
      window.removeEventListener("t2e:notice-change", changed);
      window.clearInterval(timer);
    };
  }, [load, org]);
  async function act(fn: () => Promise<unknown>) {
    setError("");
    setBusy(true);
    await attempt(
      async () => {
        await fn();
        await load();
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  return (
    <section>
      <Button variant="ghost" aria-expanded={editing} onClick={() => setEditing((v) => !v)}>
        {t("Notification watches", "알림 맡기기")}
      </Button>
      {editing && (
        <Card>
          <CardHeader>
            <CardTitle>{t("Match new notifications", "새 알림 조건")}</CardTitle>
          </CardHeader>
          <CardContent>
            <Label>
              {t("Watched source", "맡길 소스")}
              <Select value={source} onChange={(e) => setSource(e.currentTarget.value)}>
                <option value="">{t("Choose a source", "소스 선택")}</option>
                {sources.map((s) => (
                  <option value={s.id} key={s.id}>
                    {[s.name, directory?.accounts.find((a) => a.id === s.account)?.label]
                      .filter(Boolean)
                      .join(" · ")}
                  </option>
                ))}
              </Select>
            </Label>
            {!sources.length && (
              <a href="#inbox">{t("Register a notification source", "알림 소스 등록")}</a>
            )}
            <Label>
              {t("Sender contains", "보낸 사람에 포함")}
              <Input value={sender} onChange={(e) => setSender(e.currentTarget.value)} />
            </Label>
            <Label>
              {t("Subject contains", "제목에 포함")}
              <Input value={subject} onChange={(e) => setSubject(e.currentTarget.value)} />
            </Label>
            <Label>
              <Input
                type="checkbox"
                checked={important}
                onChange={(e) => setImportant(e.currentTarget.checked)}
              />
              {t("Only important or needs reply", "중요·답장 필요만")}
            </Label>
            <Button
              disabled={busy || !source}
              onClick={() =>
                void act(() =>
                  command("saveWatch", { source, sender, subject, importantOnly: important }),
                )
              }
            >
              {t("Save watch", "조건 저장")}
            </Button>
            <ul>
              {watches.map((w) => (
                <li key={w.id}>
                  {[w.name, w.sender, w.subject, w.importantOnly ? t("Important", "중요") : null]
                    .filter(Boolean)
                    .join(" · ")}{" "}
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void act(() => command("removeWatch", { id: w.id }))}
                  >
                    {t("Remove watch", "조건 삭제")}
                  </Button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}
      {!!notices.length && (
        <section aria-label={t("Matching notifications", "조건에 맞는 알림")}>
          <h3>{t("Matching notifications", "조건에 맞는 알림")}</h3>
          {notices.map((n) => (
            <article key={n.id}>
              <h4>{n.title}</h4>
              <p>
                {n.source} · {n.sender}
              </p>
              <Button
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    const task = await command<{ thread: string }>("handoff", {
                      notice: n.id,
                      language,
                    });
                    onOpen(task.thread);
                  })
                }
              >
                {n.thread
                  ? t("Open bot task", "봇 작업 열기")
                  : t("Review with bot", "봇에게 맡기기")}
              </Button>
            </article>
          ))}
        </section>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
