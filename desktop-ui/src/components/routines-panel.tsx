import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { errorMessage } from "@/lib/error-text";
import { useHostEvent } from "@/lib/host-events";
import { useAction } from "@/lib/use-action";
import { useNow } from "@/lib/use-now";
import { useOrgSessionRows, useWorkspaceProjects } from "@/lib/use-workspace";
import { call, nativeWorkspace, poll } from "@/lib/workspace";
import { useEffect, useEffectEvent, useState } from "react";
import { savedModelSelection } from "./model-settings";
import type { WorkSeed } from "./project-workspace";
import { RoutineEditor } from "./routine-editor";
import { type Routine, RoutineItem } from "./routine-item";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";

type Filter = "all" | "enabled" | "paused";
const newRoutine = (spaceId: string, now: number, name = "", prompt = ""): Routine => ({
  id: "",
  spaceId,
  name,
  provider: "claude",
  prompt,
  ...savedModelSelection("claude"),
  nextRun: new Date(now + 3600000).toISOString(),
  repeat: "daily",
  enabled: false,
  lastStatus: null,
  lastSession: null,
});

function NoRoutines({ filtered, connected }: { filtered: boolean; connected: boolean }) {
  const t = useText();
  return (
    <article>
      <h3>
        {filtered
          ? t("Nothing found", "검색 결과가 없어요")
          : t("No routines yet", "등록된 루틴이 없어요")}
      </h3>
      <p>
        {connected
          ? t("Use Add routine to schedule work.", "루틴 추가에서 예약할 일을 등록하세요.")
          : t(
              "Connect a project first, then schedule work.",
              "프로젝트를 연결한 뒤 예약할 일을 등록해 주세요.",
            )}
      </p>
    </article>
  );
}

export function RoutinesPanel({
  org,
  onProject,
  seed,
  canEdit = true,
  confirmRemoval = false,
}: {
  org: string;
  onProject: (seed: WorkSeed) => void;
  seed?: { prompt: string; title: string; nonce: number } | null;
  canEdit?: boolean;
  confirmRemoval?: boolean;
}) {
  const t = useText();
  const { projects: connected, assistantProjects } = useWorkspaceProjects(org);
  const includeToday = org === "all" || org === "personal";
  const projects = [...connected, ...assistantProjects.filter((p) => p.id !== "today")];
  if (includeToday) {
    projects.push({
      id: "today",
      name: t("Today", "오늘"),
      org: "personal",
      assistant: true,
      path: "",
    });
  }
  const sessions = useOrgSessionRows(
    includeToday ? "all" : org,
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
  const { busy, error, run: execute, setError } = useAction("");
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const describe = (e: unknown) =>
    errorMessage(e, t("Could not change this routine.", "루틴을 바꾸지 못했어요."));
  const refresh = () => poll("list_routines").then(setItems);
  const load = () =>
    void refresh().catch((e) =>
      setError(errorMessage(e, t("Could not load routines.", "루틴을 불러오지 못했어요."))),
    );
  const now = useNow(60000);
  const ready = projects.length > 0;
  const offered = `${seed?.nonce}\n${ready}`;
  const [offeredFor, setOfferedFor] = useState<string | null>(null);
  const firstProjectId = projects[0]?.id;
  if (offeredFor !== offered) {
    setOfferedFor(offered);
    const today = projects.find((p) => p.id === "today") || projects[0];
    if (seed && today) setDraft(newRoutine(today.id, now, seed.title.slice(0, 80), seed.prompt));
  }
  const loadFirst = useEffectEvent(load);
  useEffect(() => {
    if (nativeWorkspace) loadFirst();
  }, []);
  useHostEvent(["t2e:routines", "t2e:routine-error", "t2e:jobs"], load);
  const save = (item: Routine) =>
    execute(async () => {
      await call("save_routine", { item });
      await refresh();
      setDraft(null);
    }, describe);
  const remove = (id: string) =>
    void call("remove_routine", { id })
      .then(refresh)
      .catch((e) => setError(describe(e)));
  const shown = items.filter(
    (r) =>
      projects.some((p) => p.id === r.spaceId) &&
      r.name.toLowerCase().includes(query.toLowerCase()) &&
      (filter === "all" || r.enabled === (filter === "enabled")),
  );
  return (
    <div className="tool-pane routines-page">
      <div className="tool-controls">
        <h2>{t("Routines", "루틴")}</h2>
        <Button
          disabled={!canEdit || !nativeWorkspace || !projects.length}
          onClick={() => firstProjectId && setDraft(newRoutine(firstProjectId, Date.now()))}
        >
          {t("Add routine", "루틴 추가")}
        </Button>
      </div>
      <p>
        {t(
          "Routines run while the Mac app is open. One missed during sleep runs once after waking. A routine tied to a chat continues there and waits in the queue while that chat is working.",
          "Mac 앱이 켜져 있을 때 실행해요. 잠든 동안 놓친 예약은 깨어난 뒤 한 번 실행해요. 기존 대화를 고르면 그 대화에서 이어서 실행하고, 작업 중이면 대기열에 넣어요.",
        )}
      </p>
      {!draft && <ErrorLine>{error}</ErrorLine>}
      <div className="tool-controls routine-filters">
        <Input
          aria-label={t("Search routines", "루틴 검색")}
          placeholder={t("Search routines", "루틴 검색")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <Select
          label={t("Routine state", "루틴 상태")}
          value={filter}
          onValueChange={(value) => setFilter(value as Filter)}
          options={[
            { value: "all", label: t("All", "전체") },
            { value: "enabled", label: t("On", "켜진 예약") },
            { value: "paused", label: t("Off", "꺼진 예약") },
          ]}
        />
      </div>
      {draft && (
        <RoutineEditor
          draft={draft}
          setDraft={setDraft}
          items={items}
          projects={projects}
          sessions={sessions}
          busy={busy}
          error={error}
          onSave={() => void save(draft)}
          onClose={() => setDraft(null)}
        />
      )}
      <div className="routine-list">
        {shown.map((r) => (
          <RoutineItem
            key={r.id}
            routine={r}
            projectName={projects.find((p) => p.id === r.spaceId)?.name}
            parentName={items.find((item) => item.id === r.afterRoutine)?.name}
            sessions={sessions}
            canEdit={canEdit}
            confirmRemoval={confirmRemoval}
            onChanged={({ enabled, nextRun }) =>
              setItems((rows) =>
                rows.map((row) => (row.id === r.id ? { ...row, enabled, nextRun } : row)),
              )
            }
            onStale={load}
            onEdit={() => setDraft(r)}
            onRemove={() => remove(r.id)}
            onOpen={(sessionId) =>
              onProject({
                projectId: r.spaceId,
                sessionId,
                provider: r.provider,
                prompt: "",
                nonce: Date.now(),
              })
            }
          />
        ))}
        {!shown.length && (
          <NoRoutines filtered={!!query || filter !== "all"} connected={projects.length > 0} />
        )}
      </div>
    </div>
  );
}
