import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { attempt, attemptSync } from "../../lib/attempt";
import { useJobUpdates } from "../jobs/useJobUpdates";
import { type Language, type RunnerId, runnerChoices } from "../onboarding/model";
import { useDirectory } from "../organizations/store";
import { type Conversation, type Project, query } from "../workspace/api";

type Repeat = "once" | "daily" | "weekdays" | "weekly";
type Condition = "success" | "failure" | "always";
type Trigger =
  | { kind: "clock"; at: number; repeat: Repeat }
  | { kind: "after"; parent: string; on: Condition };
type Reference = { id: string; organization: string; project: string | null };
type Definition = {
  name: string;
  project: string;
  thread: string | null;
  prompt: string;
  options: { runner: RunnerId; model: string; effort?: string | null };
  trigger: Trigger;
  artifactRef?: Reference | null;
};
type Routine = {
  id: string;
  spec: Definition;
  enabled: boolean;
  nextAt: number | null;
  last: { status: string; detail: string | null; thread: string; at: number } | null;
};
const call = (organization: string, action: Record<string, unknown>) =>
  invoke<Routine[]>("routines_control", { organization, action });
export const isRoutineCommand = (text: string) =>
  /^(?:\/routines?|루틴(?:\s*목록)?|show routines)$/iu.test(text.trim());
function dateField(at: number) {
  const d = new Date(at * 1000);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
const blank = (): Definition => ({
  name: "",
  project: "",
  thread: null,
  prompt: "",
  options: { runner: "codex", model: "" },
  trigger: { kind: "clock", at: Math.ceil(Date.now() / 60000) * 60 + 3600, repeat: "once" },
});

export function RoutinesPanel({
  language,
  organization: bound,
  project: lockedProject,
  inline = false,
}: { language: Language; organization?: string | null; project?: string; inline?: boolean }) {
  const ko = language === "ko";
  const t = (en: string, kr: string) => (ko ? kr : en);
  const { directory } = useDirectory();
  const [selected, setSelected] = useState("");
  const desired = bound !== undefined ? bound : selected || directory?.current;
  const org = directory?.organizations.find((o) => o.id === desired)?.id || "";
  const [rows, setRows] = useState<Routine[]>([]);
  const [projects, setProjects] = useState<Project[]>([]);
  const [threads, setThreads] = useState<Conversation[]>([]);
  const [draft, setDraft] = useState(blank);
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, work] = useState(false);
  const generation = useRef(0);
  const orgRef = useRef(org);
  useLayoutEffect(() => {
    orgRef.current = org;
  }, [org]);
  const update = (patch: Partial<Definition>) => setDraft((s) => ({ ...s, ...patch }));
  const refresh = useCallback(async () => {
    const tag = ++generation.current;
    if (!org) return;
    const values = await call(org, { kind: "list" });
    if (tag === generation.current) setRows(values);
  }, [org]);
  useEffect(() => {
    setRows([]);
    setProjects([]);
    setError("");
    setEditing(null);
    let active = true;
    if (org) {
      void refresh().catch((e) => {
        if (active) setError(String(e));
      });
      if (!inline)
        void query<Project[]>({ kind: "projects" })
          .then((v) => {
            if (active) setProjects(v.filter((p) => p.org === org));
          })
          .catch((e) => {
            if (active) setError(String(e));
          });
    }
    return () => {
      active = false;
      ++generation.current;
    };
  }, [org, refresh, inline]);
  useJobUpdates(() => {
    void refresh().catch((e) => setError(String(e)));
  });
  useEffect(() => {
    setThreads([]);
    let active = true;
    if (draft.project && !inline)
      void query<Conversation[]>({
        kind: "threads",
        space: draft.project,
        search: "",
        archived: false,
      })
        .then((v) => {
          if (active) setThreads(v);
        })
        .catch((e) => {
          if (active) setError(String(e));
        });
    return () => {
      active = false;
    };
  }, [draft.project, inline]);
  useEffect(() => {
    if (inline || !directory) return;
    const key = "t2e:routine-artifact";
    const receive = () => {
      const saved = sessionStorage.getItem(key);
      if (!saved) return;
      sessionStorage.removeItem(key);
      attemptSync(
        () => {
          const r = JSON.parse(saved) as Reference;
          if (!directory.organizations.some((o) => o.id === r.organization))
            throw new Error("Choose an available organization.");
          setSelected(r.organization);
          setEditing(null);
          setDraft({ ...blank(), project: r.project || "", artifactRef: r });
        },
        (e) => {
          setError(String(e));
        },
      );
    };
    receive();
    window.addEventListener(key, receive);
    return () => window.removeEventListener(key, receive);
  }, [inline, directory]);
  async function act(action: Record<string, unknown>) {
    if (!org || busy) return;
    work(true);
    setError("");
    const tag = ++generation.current;
    return await attempt(
      async () => {
        const updated = await call(org, action);
        if (org === orgRef.current && generation.current === tag) {
          setRows(updated);
          if (action.kind === "save") {
            setEditing(null);
            setDraft(blank());
          }
        }
        return true;
      },
      async (e) => {
        if (org === orgRef.current) setError(String(e));
        return false;
      },
      async () => {
        work(false);
      },
    );
  }
  const existing = rows.find((r) => r.id === editing);
  const timing = draft.trigger;
  const shown = rows.filter((r) => !lockedProject || r.spec.project === lockedProject);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Scheduled routines", "예약 루틴")}</CardTitle>
      </CardHeader>
      <CardContent>
        {!inline && (
          <Label>
            {t("Routine organization", "루틴 조직")}
            <Select
              value={org}
              onChange={(e) => {
                setSelected(e.target.value);
                setDraft(blank());
              }}
            >
              <option value="">{t("Choose organization", "조직 선택")}</option>
              {directory?.organizations.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </Select>
          </Label>
        )}
        {!org && (
          <p>{t("Choose an organization to see its routines.", "루틴을 볼 조직을 선택하세요.")}</p>
        )}
        {org && (
          <>
            <ul>
              {shown.map((r) => (
                <li key={r.id}>
                  <strong>{r.spec.name}</strong> ·{" "}
                  {r.enabled ? t("Enabled", "사용 중") : t("Paused", "일시정지")}{" "}
                  {r.nextAt && r.enabled && (
                    <time dateTime={new Date(r.nextAt * 1000).toISOString()}>
                      {new Date(r.nextAt * 1000).toLocaleString(ko ? "ko-KR" : "en-US")}
                    </time>
                  )}
                  {r.last && (
                    <span>
                      {" "}
                      · {r.last.status} {r.last.detail}
                    </span>
                  )}{" "}
                  <Button
                    disabled={busy}
                    variant="outline"
                    onClick={() => void act({ kind: "toggle", id: r.id, enabled: !r.enabled })}
                  >
                    {r.enabled
                      ? t(`Pause ${r.spec.name}`, `${r.spec.name} 일시정지`)
                      : t(`Enable ${r.spec.name}`, `${r.spec.name} 켜기`)}
                  </Button>
                  {!inline && (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        setEditing(r.id);
                        setDraft(r.spec);
                      }}
                    >
                      {t(`Edit ${r.spec.name}`, `${r.spec.name} 수정`)}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            {!shown.length && <p>{t("No scheduled routines here.", "예약된 루틴이 없어요.")}</p>}
            {!inline && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const spec = {
                    ...draft,
                    artifactRef: draft.artifactRef?.id
                      ? { id: draft.artifactRef.id, organization: org, project: draft.project }
                      : null,
                  };
                  void act({ kind: "save", id: editing, spec, enabled: existing?.enabled ?? true });
                }}
              >
                <Label>
                  {t("Routine name", "루틴 이름")}
                  <Input
                    required
                    maxLength={160}
                    value={draft.name}
                    onChange={(e) => update({ name: e.target.value })}
                  />
                </Label>
                <Label>
                  {t("Routine project", "루틴 프로젝트")}
                  <Select
                    required
                    value={draft.project}
                    onChange={(e) => update({ project: e.target.value, thread: null })}
                  >
                    <option value="">{t("Choose project", "프로젝트 선택")}</option>
                    {projects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </Select>
                </Label>
                <Label>
                  {t("Run in conversation", "실행할 대화")}
                  <Select
                    value={draft.thread || ""}
                    onChange={(e) => update({ thread: e.target.value || null })}
                  >
                    <option value="">
                      {t("Create a conversation for each run", "실행할 때마다 새 대화")}
                    </option>
                    {threads.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.title}
                      </option>
                    ))}
                  </Select>
                </Label>
                <Label>
                  {t("AI runner on this Mac", "이 Mac에서 실행할 AI")}
                  <Select
                    value={draft.options.runner}
                    onChange={(e) =>
                      update({ options: { ...draft.options, runner: e.target.value as RunnerId } })
                    }
                  >
                    {runnerChoices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.name}
                      </option>
                    ))}
                  </Select>
                </Label>
                <Label>
                  {t("Instructions", "실행 지침")}
                  <Textarea
                    required
                    value={draft.prompt}
                    onChange={(e) => update({ prompt: e.target.value })}
                  />
                </Label>
                <Label>
                  {t("Workflow or script ID (optional)", "워크플로 또는 스크립트 ID (선택)")}
                  <Input
                    value={draft.artifactRef?.id || ""}
                    onChange={(e) =>
                      update({
                        artifactRef: {
                          id: e.target.value.trim(),
                          organization: org,
                          project: draft.project,
                        },
                      })
                    }
                  />
                </Label>
                <Label>
                  {t("Trigger", "실행 조건")}
                  <Select
                    value={timing.kind}
                    onChange={(e) =>
                      update({
                        trigger:
                          e.target.value === "after"
                            ? { kind: "after", parent: "", on: "success" }
                            : blank().trigger,
                      })
                    }
                  >
                    <option value="clock">{t("At a scheduled time", "정해진 시각에")}</option>
                    <option value="after">
                      {t("After another routine", "다른 루틴이 끝나면")}
                    </option>
                  </Select>
                </Label>
                {timing.kind === "clock" ? (
                  <>
                    <Label>
                      {t("Scheduled time", "예약 시각")}
                      <Input
                        required
                        type="datetime-local"
                        value={Number.isFinite(timing.at) ? dateField(timing.at) : ""}
                        onChange={(e) =>
                          update({
                            trigger: { ...timing, at: new Date(e.target.value).getTime() / 1000 },
                          })
                        }
                      />
                    </Label>
                    <Label>
                      {t("Repeat", "반복")}
                      <Select
                        value={timing.repeat}
                        onChange={(e) =>
                          update({ trigger: { ...timing, repeat: e.target.value as Repeat } })
                        }
                      >
                        {(["once", "daily", "weekdays", "weekly"] as const).map((v, i) => (
                          <option key={v} value={v}>
                            {ko ? ["한 번", "매일", "평일", "매주"][i] : v}
                          </option>
                        ))}
                      </Select>
                    </Label>
                  </>
                ) : (
                  <>
                    <Label>
                      {t("After routine", "선행 루틴")}
                      <Select
                        required
                        value={timing.parent}
                        onChange={(e) => update({ trigger: { ...timing, parent: e.target.value } })}
                      >
                        <option value="">{t("Choose routine", "루틴 선택")}</option>
                        {rows
                          .filter((r) => r.id !== editing)
                          .map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.spec.name}
                            </option>
                          ))}
                      </Select>
                    </Label>
                    <Label>
                      {t("When it finishes", "완료 조건")}
                      <Select
                        value={timing.on}
                        onChange={(e) =>
                          update({ trigger: { ...timing, on: e.target.value as Condition } })
                        }
                      >
                        {(["success", "failure", "always"] as const).map((v, i) => (
                          <option key={v} value={v}>
                            {ko ? ["성공", "실패", "항상"][i] : v}
                          </option>
                        ))}
                      </Select>
                    </Label>
                  </>
                )}
                <Button
                  type="submit"
                  disabled={busy || !projects.some((p) => p.id === draft.project)}
                >
                  {t("Save routine", "루틴 저장")}
                </Button>
                {editing && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setEditing(null);
                      setDraft(blank());
                    }}
                  >
                    {t("Cancel", "취소")}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => document.getElementById("worker-locations")?.scrollIntoView?.()}
                >
                  {t("Schedule a supported task on a server", "서버에서 지원하는 작업 예약")}
                </Button>
              </form>
            )}
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </CardContent>
    </Card>
  );
}
