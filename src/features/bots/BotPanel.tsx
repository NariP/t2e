import { useCallback, useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { attempt } from "../../lib/attempt";
import { useJobUpdates } from "../jobs/useJobUpdates";
import type { Language, RunnerId } from "../onboarding/model";
import type { Bot, Project } from "../workspace/api";
import { type Definition, type Details, type Proposal, botAction } from "./controls";
const initial: Definition = { name: "", duty: "", skills: [], projects: [], runner: null };
export function BotPanel({
  org,
  bot,
  projects,
  language,
  onChange,
}: { org: string; bot?: Bot; projects: Project[]; language: Language; onChange: () => void }) {
  const t = (en: string, ko: string) => (language === "ko" ? ko : en);
  const [expanded, setOpen] = useState(false);
  const open = expanded || Boolean(bot?.gated);
  const [details, setDetails] = useState<Details | null>(null);
  const [d, edit] = useState<Definition>(initial);
  const [changes, setChanges] = useState<Proposal[]>([]);
  const [error, report] = useState("");
  const [busy, work] = useState(false);
  const botId = bot?.id;
  const load = useCallback(async () => {
    const [record, proposals] = await Promise.all([
      botId ? botAction<Details>(org, { kind: "details", bot: botId }) : Promise.resolve(null),
      botAction<Proposal[]>(org, { kind: "proposals" }),
    ]);
    return (resetForm = true) => {
      setDetails(record);
      if (resetForm) edit(record?.definition ?? initial);
      setChanges(proposals);
    };
  }, [org, botId]);
  useEffect(() => {
    if (!open) return;
    let live = true;
    void load()
      .then((update) => {
        if (live) update();
      })
      .catch((e) => {
        if (live) report(String(e));
      });
    return () => {
      live = false;
    };
  }, [open, load]);
  useJobUpdates(() => {
    if (open)
      void load()
        .then((update) => update(false))
        .catch((e) => report(String(e)));
  });
  async function run(operation: Record<string, unknown>) {
    work(true);
    report("");
    await attempt(
      async () => {
        await botAction(org, operation);
        (await load())(operation.kind === "propose" || operation.kind === "decide");
        onChange();
      },
      async (e) => {
        report(String(e));
      },
      async () => {
        work(false);
      },
    );
  }
  const patch = (fields: Partial<Definition>) => edit((current) => ({ ...current, ...fields }));
  return (
    <section>
      <Button variant="outline" aria-expanded={open} onClick={() => setOpen(!open)}>
        {bot ? t("Bot settings", "봇 설정") : t("Bot proposals", "봇 제안")}
      </Button>
      {open && (
        <div>
          {changes
            .filter((p) => !bot || p.bot === bot.id)
            .map((p) => (
              <div key={p.id}>
                <p>
                  {p.definition.name} · {p.definition.duty}
                </p>
                <p>
                  {[
                    ...p.definition.skills,
                    ...p.definition.projects.map(
                      (id) => projects.find((p) => p.id === id)?.name ?? id,
                    ),
                    p.definition.runner,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
                <Button
                  disabled={busy}
                  onClick={() => void run({ kind: "decide", proposal: p.id, approve: true })}
                >
                  {t("Approve bot definition", "봇 정의 승인")}
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void run({ kind: "decide", proposal: p.id, approve: false })}
                >
                  {t("Dismiss proposal", "제안 닫기")}
                </Button>
              </div>
            ))}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void run({ kind: "propose", bot: bot?.id ?? null, definition: d });
            }}
          >
            <Label>
              {t("Proposed name", "제안할 이름")}
              <Input required value={d.name} onChange={(e) => patch({ name: e.target.value })} />
            </Label>
            <Label>
              {t("Responsibility", "담당 업무")}
              <Textarea value={d.duty} onChange={(e) => patch({ duty: e.target.value })} />
            </Label>
            <Label>
              {t("Skills, comma-separated", "스킬 (쉼표로 구분)")}
              <Input
                value={d.skills.join(",")}
                onChange={(e) => patch({ skills: e.target.value ? e.target.value.split(",") : [] })}
              />
            </Label>
            <Label>
              {t("Bot runner", "봇 실행기")}
              <Select
                value={d.runner ?? ""}
                onChange={(e) => patch({ runner: (e.target.value || null) as RunnerId | null })}
              >
                <option value="">{t("Account default", "계정 기본값")}</option>
                {["claude", "codex", "gemini"].map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </Select>
            </Label>
            {projects.filter((p) => p.org === org).length > 0 && (
              <fieldset>
                <legend>
                  {t(
                    "Project scope · empty includes the organization",
                    "프로젝트 범위 · 비우면 조직 전체",
                  )}
                </legend>
                {projects
                  .filter((p) => p.org === org)
                  .map((p) => (
                    <Label key={p.id}>
                      <input
                        type="checkbox"
                        checked={d.projects.includes(p.id)}
                        onChange={(e) =>
                          patch({
                            projects: e.target.checked
                              ? [...d.projects, p.id]
                              : d.projects.filter((id) => id !== p.id),
                          })
                        }
                      />
                      {p.name}
                    </Label>
                  ))}
              </fieldset>
            )}
            <Button disabled={busy || !d.name.trim()} type="submit">
              {t("Propose definition", "정의 제안")}
            </Button>
          </form>
          {bot && details && (
            <>
              <Label>
                <input
                  type="checkbox"
                  checked={details.autonomous}
                  onChange={(e) =>
                    void run({ kind: "autonomy", bot: bot.id, enabled: e.target.checked })
                  }
                />
                {t(
                  "Continue with the connected AI after assigned tasks",
                  "맡긴 작업이 끝나면 연결한 AI로 다음 작업 이어가기",
                )}
              </Label>
              {details.next.map((next) => (
                <fieldset key={next.id}>
                  <legend>
                    {next.design
                      ? t(
                          "Proceed to implementation with the recommendations?",
                          "모두 추천안대로 구현할까요?",
                        )
                      : t("Approve the next action?", "다음 작업을 승인할까요?")}
                  </legend>
                  <p>
                    {next.text} · {next.risk}
                  </p>
                  <p>{next.recommendation}</p>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      void run({ kind: "decideNext", bot: bot.id, id: next.id, approve: true })
                    }
                  >
                    {t("Approve next task", "다음 작업 승인")}
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={busy}
                    onClick={() =>
                      void run({ kind: "decideNext", bot: bot.id, id: next.id, approve: false })
                    }
                  >
                    {t("Stop here", "여기서 중지")}
                  </Button>
                </fieldset>
              ))}
              <Label>
                <input
                  type="checkbox"
                  checked={details.motion}
                  onChange={(e) =>
                    void run({ kind: "motion", bot: bot.id, enabled: e.target.checked })
                  }
                />
                {t("Animate spirit", "혼 움직임")}
              </Label>
              <fieldset>
                <legend>{t("Don’t ask this bot again", "이 봇에 다시 묻지 않기")}</legend>
                {["publish", "merge", "send", "delete-outside"].map((k) => (
                  <Label key={k}>
                    <input
                      type="checkbox"
                      checked={details.ask.includes(k)}
                      onChange={(e) =>
                        void run({
                          kind: "setAsk",
                          bot: bot.id,
                          category: k,
                          allowed: e.target.checked,
                        })
                      }
                    />
                    {k}
                  </Label>
                ))}
              </fieldset>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      )}
    </section>
  );
}
