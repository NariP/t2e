import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import type { Language } from "../onboarding/model";
interface Overview {
  projects: number;
  waiting: number;
  running: number;
  cards: {
    thread: string;
    space: string;
    title: string;
    name: string;
    state: "waiting" | "running" | "idle";
  }[];
}
export function TodayOverview({
  organization,
  language,
  revision,
  onOpen,
}: {
  organization: string | null;
  language: Language;
  revision: number;
  onOpen: (space: string, thread: string) => void;
}) {
  const [value, setValue] = useState<Overview | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const sequence = { value: revision };
    let live = true;
    const refresh = () => {
      sequence.value += 1;
      const ticket = sequence.value;
      void invoke<Overview>("today_overview", { organization }).then(
        (v) => {
          if (live && ticket === sequence.value) {
            setValue(v);
            setError("");
          }
        },
        (e) => {
          if (live && ticket === sequence.value) setError(String(e));
        },
      );
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      live = false;
      window.removeEventListener("focus", refresh);
    };
  }, [organization, revision]);
  const t = (en: string, kr: string) => (language === "ko" ? kr : en);
  return (
    <section aria-label={t("Today overview", "오늘 개요")}>
      <div className="today-welcome">
        <div>
          <p>{t("Hello!", "안녕하세요!")}</p>
          <h1>
            {value?.waiting
              ? t("You have work to confirm.", "확인이 필요한 일이 있어요.")
              : value?.running
                ? t("Your work is in progress.", "맡겨 둔 작업을 진행하고 있어요.")
                : t("Let’s plan today’s work together.", "오늘 할 일을 같이 정리해요.")}
          </h1>
          {value && (
            <p>
              {t("Projects", "프로젝트")} {value.projects} ·{" "}
              {t("Waiting for confirmation", "확인 대기")} {value.waiting} ·{" "}
              {t("Running", "실행 중")} {value.running}
            </p>
          )}
        </div>
        <Button
          variant="link"
          className="today-inbox-link"
          onClick={() => {
            location.hash = "inbox";
          }}
        >
          {t("View inbox", "알림함 보기")}
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="t2e-message">
        <img src="/brand/momo-face-64.webp" alt="T2E" />
        <p>
          {t(
            "Ask about today’s work or give me a task. Development happens in your connected projects.",
            "오늘의 업무를 물어보거나 할 일을 맡겨 주세요. 개발 작업은 연결된 프로젝트에서 진행해요.",
          )}
        </p>
      </div>
      {value && (
        <div className="briefing-cards">
          {value.cards.map((c) => (
            <article key={c.thread}>
              <div className="briefing-meta">
                <span>{c.name}</span>
                <span>
                  {c.state === "waiting"
                    ? t("Needs confirmation", "확인 필요")
                    : c.state === "running"
                      ? t("Running", "실행 중")
                      : t("Recent", "최근 대화")}
                </span>
              </div>
              <h3>{c.title}</h3>
              <Button variant="outline" onClick={() => onOpen(c.space, c.thread)}>
                {language === "ko" ? `${c.title} 열기` : `Open ${c.title}`}
              </Button>
            </article>
          ))}
          {!value.cards.length && (
            <article>
              <h3>
                {value.projects
                  ? t("Start a new task", "새 작업을 시작해 보세요")
                  : t("Connect a project", "프로젝트를 연결해 주세요")}
              </h3>
              <p>
                {t(
                  "Claude Code and Codex share the same project memory.",
                  "Claude Code와 Codex가 같은 프로젝트 기억을 읽고 작업해요.",
                )}
              </p>
              <Button
                variant="outline"
                onClick={() => {
                  location.hash = "projects";
                }}
              >
                {t("Open projects", "프로젝트 열기")}
              </Button>
            </article>
          )}
        </div>
      )}
    </section>
  );
}
