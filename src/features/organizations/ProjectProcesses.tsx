import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { attempt } from "../../lib/attempt";
import { BackgroundJobs } from "./BackgroundJobs";
import type { Language } from "./language";

type Slot = "terminal" | "dev" | "start";
type State = {
  recipes: Partial<Record<"dev" | "start", string>>;
  sessions: {
    slot: Slot;
    running: boolean;
    exitCode: number | null;
    cwd: string;
    output: string;
  }[];
  warning?: string;
};
type Action =
  | { op: "status" }
  | { op: "input"; text: string }
  | { op: "start"; slot: Slot; expected?: string; keys?: { id: string; name: string }[] }
  | { op: "stop" | "remove"; slot: Slot };
export function proposedCommand(text: string) {
  const match = /^```(?:sh|bash|shell|zsh)\r?\n([^\r\n]+)\r?\n```$/m.exec(text);
  return match && match[1].length <= 2048 && !/[\p{Cc}\p{Cf}]/u.test(match[1]) ? match[1] : null;
}

export function ProjectProcesses({
  thread,
  language,
  proposal,
  reset,
  attach,
}: {
  thread: string;
  language: Language;
  proposal: string | null;
  reset: () => void;
  attach: (s: string) => void;
}) {
  const t = (en: string, ko: string) => (language === "ko" ? ko : en);
  const [data, setData] = useState<State | null>(null);
  const [text, setText] = useState("");
  const [keys, showKeys] = useState<{ id: string; label: string }[] | null>(null);
  const [selection, select] = useState<Record<string, string>>({});
  async function listKeys() {
    try {
      setError("");
      const rows = await invoke<{ id: string; label: string }[]>("project_process", {
        thread,
        action: { op: "keys" },
      });
      select({});
      showKeys(rows);
    } catch (e) {
      setError(String(e));
    }
  }
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = useRef<() => void>(() => {});
  const locked = useRef(false);
  useEffect(() => {
    let active = true;
    let latest = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function update() {
      latest += 1;
      const request = latest;
      clearTimeout(timer);
      await attempt(
        async () => {
          const state = await invoke<State>("project_process", {
            thread,
            action: { op: "status" },
          });
          if (!active || request !== latest) return;
          setData(state);
          if (state.sessions.some((s) => s.running)) timer = setTimeout(() => void update(), 550);
        },
        (e) => {
          if (active && request === latest) setError(String(e));
        },
      );
    }
    refresh.current = () => void update();
    void update();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [thread]);
  async function perform(...actions: Action[]) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        for (const action of actions) await invoke("project_process", { thread, action });
        setText("");
        reset();
        refresh.current();
      },
      async (e) => {
        setError(String(e));
        refresh.current();
      },
      async () => {
        locked.current = false;
        setBusy(false);
      },
    );
  }
  const terminal = data?.sessions.find((s) => s.slot === "terminal");
  return (
    <Card>
      <CardContent>
        <BackgroundJobs thread={thread} language={language} />
        {proposal && (
          <fieldset>
            <legend>{t("Suggested terminal command", "제안된 터미널 명령")}</legend>
            <pre>{proposal}</pre>
            <Button
              disabled={busy}
              onClick={() =>
                void perform(
                  { op: "start", slot: "terminal" },
                  { op: "input", text: `${proposal}\n` },
                )
              }
            >
              {t("Run in shared terminal", "공유 터미널에서 실행")}
            </Button>
            <Button variant="ghost" onClick={reset}>
              {t("Cancel", "취소")}
            </Button>
          </fieldset>
        )}
        {data && !terminal?.running && (
          <div>
            <Button disabled={busy} onClick={() => void perform({ op: "start", slot: "terminal" })}>
              {t("Open terminal", "터미널 열기")}
            </Button>
            <Button disabled={busy} variant="outline" onClick={() => void listKeys()}>
              {t("Choose terminal keys", "터미널 키 선택")}
            </Button>
            {keys && (
              <fieldset>
                <legend>{t("Vault keys for this terminal", "이 터미널에서 사용할 금고 키")}</legend>
                {!keys.length && (
                  <p>
                    {t(
                      "No API keys available to this project organization.",
                      "이 프로젝트 조직에서 사용할 API 키가 없어요.",
                    )}
                  </p>
                )}
                {keys.map((k) => (
                  <div key={k.id}>
                    <Label>
                      <Input
                        type="checkbox"
                        checked={k.id in selection}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          select((prev) => {
                            const next = { ...prev };
                            if (checked)
                              next[k.id] =
                                /^[A-Z][A-Z0-9_]*_(KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS?)$/.test(
                                  k.label,
                                )
                                  ? k.label
                                  : "API_KEY";
                            else delete next[k.id];
                            return next;
                          });
                        }}
                      />
                      {k.label}
                    </Label>
                    {k.id in selection && (
                      <Label>
                        {t("Variable name", "변수 이름")}
                        <Input
                          value={selection[k.id]}
                          onChange={(e) => select({ ...selection, [k.id]: e.target.value })}
                        />
                      </Label>
                    )}
                  </div>
                ))}
                <Button
                  disabled={busy || !Object.keys(selection).length}
                  onClick={() =>
                    void perform({
                      op: "start",
                      slot: "terminal",
                      keys: Object.entries(selection).map(([id, name]) => ({ id, name })),
                    })
                  }
                >
                  {t("Open terminal with selected keys", "선택한 키로 터미널 열기")}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    showKeys(null);
                    select({});
                  }}
                >
                  {t("Cancel", "취소")}
                </Button>
              </fieldset>
            )}
          </div>
        )}
        {data &&
          (["dev", "start"] as const).map((slot) => {
            const recipe = data.recipes[slot];
            if (!recipe || data.sessions.some((s) => s.slot === slot && s.running)) return null;
            return (
              <div key={slot}>
                <code>{recipe}</code>
                <Button
                  disabled={busy}
                  onClick={() => void perform({ op: "start", slot, expected: recipe })}
                >
                  {t(`Start ${slot}`, `${slot} 서버 시작`)}
                </Button>
              </div>
            );
          })}
        {data?.sessions.map((session) => (
          <section key={session.slot} aria-label={session.slot}>
            <p>
              {session.slot} · {session.cwd} ·{" "}
              {session.running
                ? t("Running", "실행 중")
                : t(`Exited (${session.exitCode})`, `종료 (${session.exitCode})`)}
            </p>
            <pre
              aria-label={
                session.slot === "terminal"
                  ? t("Terminal output", "터미널 출력")
                  : t("Server output", "서버 출력")
              }
            >
              {session.output}
            </pre>
            {session.slot === "terminal" && session.running && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (text.trim()) void perform({ op: "input", text: `${text}\n` });
                }}
              >
                <Label>
                  {t("Terminal input", "터미널 입력")}
                  <Input
                    autoComplete="off"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                  />
                </Label>
                <Button disabled={busy || !text.trim()} type="submit">
                  {t("Send to terminal", "터미널에 입력")}
                </Button>
                <Button
                  variant="ghost"
                  type="button"
                  disabled={busy}
                  onClick={() => void perform({ op: "input", text: "\u0003" })}
                >
                  {t("Interrupt", "인터럽트")}
                </Button>
              </form>
            )}
            {session.slot === "terminal" && session.output && (
              <Button variant="ghost" onClick={() => attach(session.output)}>
                {t("Add output to message", "메시지에 출력 추가")}
              </Button>
            )}
            <Button
              variant="outline"
              disabled={busy}
              onClick={() =>
                void perform({ op: session.running ? "stop" : "remove", slot: session.slot })
              }
            >
              {session.running
                ? t(`Stop ${session.slot}`, `${session.slot} 중지`)
                : t(`Clear ${session.slot}`, `${session.slot} 기록 지우기`)}
            </Button>
          </section>
        ))}
        {(error || data?.warning) && <p role="alert">{error || data?.warning}</p>}
      </CardContent>
    </Card>
  );
}
