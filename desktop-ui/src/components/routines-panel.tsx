import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { useHostEvent } from "@/lib/host-events";
import type { Provider } from "@/lib/providers";
import { useNow } from "@/lib/use-now";
import { useOrgSessionRows, useWorkspaceProjects } from "@/lib/use-workspace";
import { call, nativeWorkspace, poll } from "@/lib/workspace";
import { useEffect, useEffectEvent, useState } from "react";
import { savedModelSelection } from "./model-settings";
import type { WorkSeed } from "./project-workspace";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input, Textarea } from "./ui/input";
import { Select } from "./ui/select";
type Routine = {
  targetSessionId?: string | null;
  lastMessageId?: string | null;
  id: string;
  projectId: string;
  name: string;
  provider: Provider;
  prompt: string;
  model: string | null;
  effort: string | null;
  nextRun: string;
  repeat: string;
  enabled: boolean;
  lastStatus: string | null;
  lastSession: string | null;
  afterRoutine?: string | null;
  afterStatus?: string;
  lastDependencyRun?: string | null;
};
export function RoutinesPanel({
  org,
  onProject,
  seed,
}: {
  org: string;
  onProject: (seed: WorkSeed) => void;
  seed?: { prompt: string; title: string; nonce: number } | null;
}) {
  const projects = useWorkspaceProjects(org).allProjects;
  const sessions = useOrgSessionRows(
    org,
    (s) => ({
      id: s.id,
      projectId: s.projectId,
      title: s.title,
      status: s.status,
      archived: s.archived,
    }),
    "both",
  );
  const [items, setItems] = useState<Routine[]>([]);
  const [draft, setDraft] = useState<Routine | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const refresh = () => poll<Routine[]>("list_routines").then(setItems);
  const now = useNow(60000);
  const ready = projects.length > 0;
  const offered = `${seed?.nonce}\n${ready}`;
  const [offeredFor, setOfferedFor] = useState<string | null>(null);
  const firstProjectId = projects[0]?.id;
  if (offeredFor !== offered) {
    setOfferedFor(offered);
    const today = projects.find((p) => p.assistant && p.org === "all") || projects[0];
    if (seed && today) {
      const s = savedModelSelection("claude");
      setDraft({
        id: "",
        projectId: today.id,
        name: seed.title.slice(0, 80),
        provider: "claude",
        prompt: seed.prompt,
        model: s.model,
        effort: s.effort,
        nextRun: new Date(now + 3600000).toISOString(),
        repeat: "daily",
        enabled: false,
        lastStatus: null,
        lastSession: null,
      });
    }
  }
  const refreshNow = useEffectEvent(refresh);
  useEffect(() => {
    if (nativeWorkspace)
      void refreshNow().catch((e) => setError(errorMessage(e, "루틴을 바꾸지 못했어요.")));
  }, []);
  useHostEvent(["t2e:routines", "t2e:routine-error", "t2e:jobs"], () => {
    void refreshNow().catch((e) => setError(errorMessage(e, "루틴을 바꾸지 못했어요.")));
  });
  const localTime = (iso: string) => {
    const d = new Date(iso);
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  };
  async function save() {
    if (!draft) return;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await call("save_routine", { item: draft });
        await refresh();
        setDraft(null);
      },
      (e) => {
        setError(errorMessage(e, "루틴을 바꾸지 못했어요."));
      },
      () => {
        setBusy(false);
      },
    );
  }
  return (
    <div className="tool-pane routines-page">
      <div className="tool-controls">
        <h2>루틴</h2>
        <Button
          disabled={!nativeWorkspace || !projects.length}
          onClick={() => {
            if (!firstProjectId) return;
            const s = savedModelSelection("claude");
            setDraft({
              id: "",
              projectId: firstProjectId,
              name: "",
              provider: "claude",
              prompt: "",
              model: s.model,
              effort: s.effort,
              nextRun: new Date(Date.now() + 3600000).toISOString(),
              repeat: "daily",
              enabled: false,
              lastStatus: null,
              lastSession: null,
            });
          }}
        >
          루틴 추가
        </Button>
      </div>
      <p>
        Mac 앱이 켜져 있을 때 실행합니다. 잠든 동안 놓친 예약은 깨어난 뒤 한 번 실행하고, 기존
        대화를 선택하면 그 대화에서 이어서 실행하고, 작업 중이면 대기열에 넣어요.
      </p>
      {error && (
        <p role="alert" className="workspace-error">
          {error}
        </p>
      )}
      <div className="tool-controls routine-filters">
        <Input
          aria-label="루틴 검색"
          placeholder="루틴 검색"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Select
          label="루틴 상태"
          value={filter}
          onValueChange={setFilter}
          options={[
            { value: "all", label: "전체" },
            { value: "enabled", label: "예약됨" },
            { value: "paused", label: "일시정지" },
          ]}
        />
      </div>
      <Dialog
        open={!!draft}
        onOpenChange={(open) => {
          if (!open) setDraft(null);
        }}
      >
        <DialogContent className="routine-dialog">
          <DialogHeader>
            <DialogTitle>{draft?.id ? "루틴 수정" : "루틴 추가"}</DialogTitle>
            <DialogDescription>프로젝트와 실행 일정을 설정하세요.</DialogDescription>
          </DialogHeader>
          {draft && (
            <form
              className="routine-editor"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <label>
                이름
                <Input
                  required
                  aria-label="루틴 이름"
                  value={draft.name}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </label>
              <Select
                label="루틴 프로젝트"
                value={draft.projectId}
                onValueChange={(projectId) =>
                  setDraft({ ...draft, projectId, targetSessionId: null })
                }
                options={projects.map((p) => ({ value: p.id, label: p.name }))}
              />
              <Select
                label="실행할 대화"
                value={draft.targetSessionId || "new"}
                onValueChange={(value) =>
                  setDraft({ ...draft, targetSessionId: value === "new" ? null : value })
                }
                options={[
                  { value: "new", label: "새 대화 만들기" },
                  ...sessions
                    .filter((s) => s.projectId === draft.projectId && !s.archived)
                    .map((s) => ({
                      value: s.id,
                      label: `${s.title}${["running", "waiting", "queued"].includes(s.status) ? " · 작업 후 실행" : ""}`,
                    })),
                  ...(draft.targetSessionId &&
                  !sessions.some((s) => s.id === draft.targetSessionId && !s.archived)
                    ? [{ value: draft.targetSessionId, label: "대상을 다시 선택하세요" }]
                    : []),
                ]}
              />
              {draft.targetSessionId ? (
                <p>
                  기존 대화의 기록·실행기·모델·권한을 그대로 이어받아요. 작업 중에는 대기 메시지로
                  표시됩니다.
                </p>
              ) : (
                ""
              )}
              {!draft.targetSessionId && (
                <Select
                  label="루틴 실행기"
                  value={draft.provider}
                  onValueChange={(p) => {
                    const provider = p as Routine["provider"];
                    setDraft({ ...draft, provider, ...savedModelSelection(provider) });
                  }}
                  options={[
                    { value: "claude", label: "Claude Code" },
                    { value: "codex", label: "Codex" },
                    { value: "gemini", label: "Gemini" },
                  ]}
                />
              )}
              <Textarea
                required
                aria-label="루틴 지침"
                placeholder="반복해서 맡길 일"
                value={draft.prompt}
                onChange={(e) => setDraft({ ...draft, prompt: e.target.value })}
              />
              <Select
                label="루틴 시작 조건"
                value={draft.afterRoutine ? "dependency" : "schedule"}
                onValueChange={(value) =>
                  setDraft({
                    ...draft,
                    afterRoutine:
                      value === "dependency"
                        ? items.find(
                            (r) =>
                              r.id !== draft.id &&
                              projects.find((p) => p.id === r.projectId)?.org ===
                                projects.find((p) => p.id === draft.projectId)?.org,
                          )?.id
                        : null,
                    afterStatus: draft.afterStatus || "success",
                  })
                }
                options={[
                  { value: "schedule", label: "예약 시간" },
                  ...(items.some(
                    (r) =>
                      r.id !== draft.id &&
                      projects.find((p) => p.id === r.projectId)?.org ===
                        projects.find((p) => p.id === draft.projectId)?.org,
                  )
                    ? [{ value: "dependency", label: "다른 루틴이 끝나면" }]
                    : []),
                ]}
              />
              {draft.afterRoutine ? (
                <>
                  <Select
                    label="선행 루틴"
                    value={draft.afterRoutine}
                    onValueChange={(afterRoutine) => setDraft({ ...draft, afterRoutine })}
                    options={items
                      .filter(
                        (r) =>
                          r.id !== draft.id &&
                          projects.find((p) => p.id === r.projectId)?.org ===
                            projects.find((p) => p.id === draft.projectId)?.org,
                      )
                      .map((r) => ({ value: r.id, label: r.name }))}
                  />
                  <Select
                    label="선행 결과"
                    value={draft.afterStatus || "success"}
                    onValueChange={(afterStatus) => setDraft({ ...draft, afterStatus })}
                    options={[
                      { value: "success", label: "성공하면 실행" },
                      { value: "failure", label: "실패·중단하면 실행" },
                      { value: "always", label: "종료되면 항상 실행" },
                    ]}
                  />
                  <p>등록 이후 끝나는 작업부터 실행합니다. 이전 결과는 다시 실행하지 않아요.</p>
                </>
              ) : (
                <>
                  <label>
                    첫 실행
                    <Input
                      type="datetime-local"
                      required
                      value={localTime(draft.nextRun)}
                      onChange={(e) => {
                        if (e.target.value)
                          setDraft({ ...draft, nextRun: new Date(e.target.value).toISOString() });
                      }}
                    />
                  </label>
                  <Select
                    label="반복 주기"
                    value={draft.repeat}
                    onValueChange={(repeat) => setDraft({ ...draft, repeat })}
                    options={[
                      { value: "once", label: "한 번" },
                      { value: "daily", label: "매일" },
                      { value: "weekdays", label: "평일" },
                      { value: "weekly", label: "매주" },
                    ]}
                  />
                </>
              )}
              <Checkbox
                checked={draft.enabled}
                onChange={(on) => setDraft({ ...draft, enabled: on })}
              >
                예약 실행 켜기
              </Checkbox>
              <p>실행 시 구독 사용량이 소비됩니다. 권한 요청은 프로젝트에서 확인할 수 있어요.</p>
              <Button type="submit" disabled={busy}>
                저장
              </Button>
              <Button type="button" variant="ghost" onClick={() => setDraft(null)}>
                취소
              </Button>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <div className="routine-list">
        {items
          .filter(
            (r) =>
              projects.some((p) => p.id === r.projectId) &&
              r.name.toLowerCase().includes(query.toLowerCase()) &&
              (filter === "all" || r.enabled === (filter === "enabled")),
          )
          .map((r) => (
            <article key={r.id}>
              <div className="briefing-meta">
                {r.enabled ? "예약됨" : "일시정지"} ·{" "}
                {projects.find((p) => p.id === r.projectId)?.name}
              </div>
              <h3>{r.name}</h3>
              <p>
                {r.targetSessionId
                  ? `기존 대화 · ${sessions.find((s) => s.id === r.targetSessionId)?.title || "대상 대화 확인 필요"}`
                  : "새 대화에서 실행"}
              </p>
              <p>{r.prompt}</p>
              <p>
                {r.afterRoutine ? (
                  `${items.find((item) => item.id === r.afterRoutine)?.name || "선행 루틴"} · ${({ success: "성공 후", failure: "실패·중단 후", always: "종료 후" } as Record<string, string>)[r.afterStatus || "success"]}`
                ) : (
                  <>
                    {new Date(r.nextRun).toLocaleString("ko-KR")} ·{" "}
                    {
                      (
                        {
                          daily: "매일",
                          once: "한 번",
                          weekly: "매주",
                          weekdays: "평일",
                        } as Record<string, string>
                      )[r.repeat]
                    }
                  </>
                )}
              </p>
              <p>
                {(r.lastMessageId
                  ? r.lastStatus
                  : sessions.find((s) => s.id === r.lastSession)?.status || r.lastStatus) ||
                  "실행 기록 없음"}
              </p>
              <Button variant="outline" onClick={() => setDraft(r)}>
                수정
              </Button>
              {r.lastSession && (
                <Button
                  variant="ghost"
                  onClick={() =>
                    r.lastSession &&
                    onProject({
                      projectId: r.projectId,
                      sessionId: r.lastSession,
                      provider: r.provider,
                      prompt: "",
                      nonce: Date.now(),
                    })
                  }
                >
                  결과
                </Button>
              )}
              <Button
                variant="ghost"
                onClick={() =>
                  void call("remove_routine", { id: r.id })
                    .then(refresh)
                    .catch((e) => setError(errorMessage(e, "루틴을 바꾸지 못했어요.")))
                }
              >
                삭제
              </Button>
            </article>
          ))}
        {!items.some(
          (r) =>
            projects.some((p) => p.id === r.projectId) &&
            r.name.toLowerCase().includes(query.toLowerCase()) &&
            (filter === "all" || r.enabled === (filter === "enabled")),
        ) && (
          <article>
            <h3>{query || filter !== "all" ? "검색 결과가 없어요" : "등록된 루틴이 없어요"}</h3>
            <p>
              {projects.length
                ? "루틴 추가에서 예약할 일을 등록하세요."
                : "프로젝트를 연결한 뒤 예약할 일을 등록해 주세요."}
            </p>
          </article>
        )}
      </div>
    </div>
  );
}
