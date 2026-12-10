import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { attempt } from "../../lib/attempt";
import type { Language } from "./language";
type State = {
  recipes: Record<string, string>;
  jobs: { id: string; recipe: string; state: string; output: string; code: number | null }[];
};
export function BackgroundJobs({ thread, language }: { thread: string; language: Language }) {
  const t = (en: string, ko: string) => (language === "ko" ? ko : en);
  const [open, show] = useState(false);
  const [list, load] = useState<State | null>(null);
  const [busy, work] = useState(false);
  const [error, report] = useState("");
  const [draft, review] = useState<{ id: string; recipe: string; expected: string } | null>(null);
  const running = !!list?.jobs.some((j) => ["queued", "starting", "running"].includes(j.state));
  useEffect(() => {
    if (!open) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      await attempt(
        async () => {
          const reply = await invoke<State>("project_background", {
            thread,
            action: { op: "list" },
          });
          if (!active) return;
          load(reply);
          if (
            running &&
            reply.jobs.some((j) => ["running", "starting", "queued"].includes(j.state))
          )
            timer = setTimeout(() => void poll(), 650);
        },
        (e) => {
          if (active) report(String(e));
        },
      );
    }
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, thread, running]);
  async function submit() {
    if (!draft || busy) return;
    work(true);
    report("");
    await attempt(
      async () => {
        load(
          await invoke<State>("project_background", { thread, action: { op: "submit", ...draft } }),
        );
        review(null);
      },
      (e) => report(String(e)),
      () => work(false),
    );
  }
  return (
    <section>
      <Button variant="outline" aria-expanded={open} onClick={() => show(!open)}>
        {t("Background commands", "백그라운드 명령")}
      </Button>
      {open && (
        <>
          {list &&
            Object.keys(list.recipes).map((name) => (
              <Button
                disabled={busy}
                key={name}
                variant="outline"
                onClick={() =>
                  review({ id: crypto.randomUUID(), recipe: name, expected: list.recipes[name] })
                }
              >
                {t(`Review background ${name}`, `백그라운드 ${name} 검토`)}
              </Button>
            ))}
          {list && !Object.keys(list.recipes).length && (
            <p>
              {t(
                "Add a project package.json script to run it in the background.",
                "프로젝트 package.json에 백그라운드로 실행할 스크립트를 추가하세요.",
              )}
            </p>
          )}
          {draft && (
            <fieldset>
              <legend>{draft.recipe}</legend>
              <pre>{draft.expected}</pre>
              <Button disabled={busy} onClick={() => void submit()}>
                {t("Queue background command", "백그라운드 명령 대기열에 추가")}
              </Button>
              <Button disabled={busy} variant="ghost" onClick={() => review(null)}>
                {t("Cancel background command", "백그라운드 명령 취소")}
              </Button>
            </fieldset>
          )}
          {list?.jobs.map((j) => (
            <article key={j.id} data-background-job={j.id}>
              <p>
                {j.recipe} · {j.state}
              </p>
              {j.output && <pre>{j.output}</pre>}
            </article>
          ))}
        </>
      )}
      {error && <output>{error}</output>}
    </section>
  );
}
