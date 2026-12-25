import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { groupByOrg } from "@/lib/bot-org";
import {
  perWorkspace,
  sameList,
  sameRow,
  useBots,
  useSyncedProjects,
  useWorkspaceSelect,
} from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { type OrganizationTag, PERSONAL, useOrganizations, visibleIn } from "@/lib/orgs";
import { projectGroups } from "@/lib/project-navigation";
import { useWorkspaceError } from "@/lib/use-workspace";
import { type Project, call, nativeWorkspace } from "@/lib/workspace";
import { workspaceLoaded, workspaceStore } from "@/lib/workspace-store";
import { FolderPlus, Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { pickFolder } from "../features/workspace/api";
import { OrganizationTagSelect } from "./organization-tag-select";
import { ProjectNavItem } from "./project-nav-item";
import { type NavRow, NavSessionRow } from "./project-nav-row";
import { deleteQuestion } from "./project-navigator-text";
import type { WorkSeed } from "./project-workspace";
import { SideNavigator } from "./side-navigator";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
let keptRows = new Map<string, NavRow>();
const navRows = perWorkspace((data) => {
  const kept = new Map<string, NavRow>();
  const all = data.sessions.map((s) => {
    const row: NavRow = {
      id: s.id,
      projectId: s.projectId,
      title: s.title,
      provider: s.provider,
      kind: s.kind,
      botId: s.botId,
      status: s.status,
      archived: !!s.archived,
      queued: !!s.followUps?.length,
    };
    const old = keptRows.get(s.id);
    const next = old && sameRow(old, row) ? old : row;
    kept.set(s.id, next);
    return next;
  });
  keptRows = kept;
  const at = new Map(data.sessions.map((s) => [s.id, Date.parse(s.updatedAt) || 0]));
  const ranked = all
    .filter((s) => s.kind !== "bot-chat")
    .sort((a, b) => (at.get(b.id) ?? 0) - (at.get(a.id) ?? 0) || a.id.localeCompare(b.id));
  return { all, ranked };
});
function byGroup(rows: NavRow[], groupId: (id: string) => string, archived: boolean) {
  const groups = new Map<string, NavRow[]>();
  for (const s of rows) {
    if (s.archived !== archived) continue;
    const group = groupId(s.projectId);
    const list = groups.get(group);
    if (list) list.push(s);
    else groups.set(group, [s]);
  }
  return groups;
}
const sameNav = (a: ReturnType<typeof navRows>, b: ReturnType<typeof navRows>) =>
  a === b || (sameList(a.all, b.all) && sameList(a.ranked, b.ranked));
export function ProjectNavigator({
  org,
  sessionId,
  onOpen,
  onOpenProject,
  onProjects,
}: {
  org: string;
  sessionId?: string;
  onOpen: (seed: WorkSeed) => void;
  onOpenProject: (id: string, name: string) => void;
  onProjects: (projects: Project[]) => void;
}) {
  const t = useText();
  const bots = useBots();
  const [selected, setSelected] = useState<string[]>([]);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [removing, setRemoving] = useState<Project | null>(null);
  const [removingBusy, setRemovingBusy] = useState(false);
  async function disconnect() {
    if (!removing) return;
    setRemovingBusy(true);
    setError("");
    await attempt(
      async () => {
        await call("disconnect_project", { projectId: removing.id });
        setRemoving(null);
      },
      (e) => {
        setError(
          errorMessage(
            e,
            t("Couldn't finish the project action.", "프로젝트 작업을 마치지 못했어요."),
          ),
        );
      },
      () => setRemovingBusy(false),
    );
  }
  const [adding, setAdding] = useState(false);
  const [tag, setTag] = useState<OrganizationTag>(PERSONAL);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const projects = useSyncedProjects();
  const nav = useWorkspaceSelect(navRows, sameNav);
  const rows = nav.all;
  const syncError = useWorkspaceError();
  const [query, setQuery] = useState("");
  const [archived, setArchived] = useState(false);
  const [error, setError] = useState("");
  const listed = `${org}\n${archived}\n${query}`;
  const [listedFor, setListedFor] = useState(listed);
  if (listedFor !== listed) {
    setListedFor(listed);
    setSelected([]);
    setDeleteOpen(false);
  }
  const grouping = useMemo(() => projectGroups(projects), [projects]);
  const archivedRows = rows.filter(
    (s) =>
      s.archived &&
      projects.some(
        (p) =>
          !p.assistant &&
          p.id === s.projectId &&
          visibleIn(p.org, org) &&
          `${p.name} ${s.title}`.toLowerCase().includes(query.toLowerCase()),
      ),
  );
  const eligible = archivedRows.filter(
    (s) => !["running", "waiting", "queued", "sleeping"].includes(s.status) && !s.queued,
  );
  const selectedRows = eligible.filter((s) => selected.includes(s.id));
  const listedByGroup = useMemo(
    () => byGroup(nav.ranked, grouping.groupId, archived),
    [nav.ranked, grouping, archived],
  );
  const needle = query.toLowerCase();
  const organizations = useOrganizations();
  const listedProjects = grouping.roots
    .filter((p) => visibleIn(p.org, org))
    .map((project) => ({
      project,
      sessions: (listedByGroup.get(project.id) ?? []).filter((s) =>
        `${project.name} ${s.title}`.toLowerCase().includes(needle),
      ),
    }))
    .filter(
      ({ project, sessions }) =>
        !query || sessions.length || project.name.toLowerCase().includes(needle),
    );
  const groups = groupByOrg(listedProjects, ({ project }) => project.org, t, organizations);
  const selectSession = (id: string, on: boolean) =>
    setSelected((old) => (on ? [...old, id] : old.filter((x) => x !== id)));
  async function deleteSelected() {
    if (!selectedRows.length) return;
    setDeleting(true);
    setError("");
    const ids = selectedRows.map((s) => s.id);
    await attempt(
      async () => {
        await call("delete_archived_sessions", { sessionIds: ids });
        setSelected([]);
        setDeleteOpen(false);
        await workspaceStore.refresh();
      },
      (e) => {
        setError(
          errorMessage(
            e,
            t("Couldn't finish the project action.", "프로젝트 작업을 마치지 못했어요."),
          ),
        );
      },
      () => {
        setDeleting(false);
      },
    );
  }
  useEffect(() => {
    if (workspaceLoaded()) onProjects(projects);
  }, [projects, onProjects]);
  useEffect(() => {
    if (syncError) setError(syncError);
  }, [syncError]);
  async function connect(target: string) {
    setAdding(false);
    return await attempt(
      async () => {
        const path = await pickFolder();
        if (typeof path !== "string") return;
        const p = await call("connect_project", { path, org: target });
        await workspaceStore.refresh();
        onOpenProject(p.id, path.split("/").pop() || t("Project", "프로젝트"));
      },
      (e) => {
        setError(
          errorMessage(
            e,
            t("Couldn't finish the project action.", "프로젝트 작업을 마치지 못했어요."),
          ),
        );
      },
    );
  }
  return (
    <SideNavigator
      title={t("Projects", "프로젝트")}
      label={t("Projects and chats", "프로젝트와 대화")}
      storageKey="t2e.project-nav.collapsed"
      actions={
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!nativeWorkspace}
          aria-label={t("Add project", "프로젝트 추가")}
          title={t("Add project", "프로젝트 추가")}
          onClick={() => (org === "all" ? setAdding(true) : void connect(org))}
        >
          <FolderPlus />
        </Button>
      }
      after={
        <>
          <Dialog
            open={deleteOpen}
            onOpenChange={(v) => {
              if (!deleting) setDeleteOpen(v);
            }}
          >
            <DialogContent>
              <DialogTitle>{t("Delete archived chats", "보관한 대화 삭제")}</DialogTitle>
              <DialogDescription>{deleteQuestion(t, selectedRows.length)}</DialogDescription>
              <ul className="archive-delete-list">
                {selectedRows.map((s) => (
                  <li key={s.id}>{s.title}</li>
                ))}
              </ul>
              <ErrorLine>{error}</ErrorLine>
              <div className="project-remove-actions">
                <Button variant="outline" disabled={deleting} onClick={() => setDeleteOpen(false)}>
                  {t("Cancel", "취소")}
                </Button>
                <Button
                  disabled={deleting || !selectedRows.length}
                  onClick={() => void deleteSelected()}
                >
                  {deleting
                    ? t("Deleting…", "삭제 중…")
                    : t("Delete {count}", "{count}개 삭제", { count: selectedRows.length })}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
          <Dialog
            open={!!removing}
            onOpenChange={(v) => {
              if (!v && !removingBusy) setRemoving(null);
            }}
          >
            <DialogContent>
              <DialogTitle>{t("Remove project", "프로젝트 제거")}</DialogTitle>
              <DialogDescription>
                {t(
                  "Remove {name} from the T2E list? The folder and chat history stay. Connect the same folder again to restore it.",
                  "{name}을 티투이 목록에서 제거할까요? 실제 폴더와 대화 기록은 남아요. 같은 폴더를 다시 연결하면 복원됩니다.",
                  { name: removing?.name ?? "" },
                )}
              </DialogDescription>
              <ErrorLine>{error}</ErrorLine>
              <div className="project-remove-actions">
                <Button variant="outline" disabled={removingBusy} onClick={() => setRemoving(null)}>
                  {t("Cancel", "취소")}
                </Button>
                <Button disabled={removingBusy} onClick={() => void disconnect()}>
                  {removingBusy ? t("Removing…", "제거 중…") : t("Remove project", "프로젝트 제거")}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
          <Dialog open={adding} onOpenChange={setAdding}>
            <DialogContent>
              <DialogTitle>{t("Add project", "프로젝트 추가")}</DialogTitle>
              <DialogDescription>
                {t("Choose a tag for the project.", "프로젝트에 붙일 태그를 선택하세요.")}
              </DialogDescription>
              <OrganizationTagSelect
                allowCreate
                value={tag}
                onChange={(value) => {
                  if (value !== "all") setTag(value);
                }}
              />
              <Button onClick={() => void connect(tag)}>{t("Choose folder", "폴더 선택")}</Button>
            </DialogContent>
          </Dialog>
        </>
      }
    >
      <label className="project-nav-search">
        <Search size={14} />
        <Input
          bare
          aria-label={t("Search projects and chats", "프로젝트·대화 검색")}
          placeholder={t("Search", "검색")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      {archived && (
        <div className="archive-selection-toolbar">
          <Button
            variant="ghost"
            size="xs"
            disabled={deleting || !eligible.length}
            onClick={() =>
              setSelected(selectedRows.length === eligible.length ? [] : eligible.map((s) => s.id))
            }
          >
            {selectedRows.length === eligible.length && eligible.length
              ? t("Clear all", "선택 해제")
              : t("Choose all", "전체 선택")}
          </Button>
          <Button
            variant="outline"
            size="xs"
            disabled={deleting || !selectedRows.length}
            onClick={() => {
              setError("");
              setDeleteOpen(true);
            }}
          >
            {selectedRows.length
              ? t("Delete chosen ({count})", "선택 삭제 ({count})", { count: selectedRows.length })
              : t("Delete chosen", "선택 삭제")}
          </Button>
        </div>
      )}
      <div className="project-nav-list">
        {groups.map((group) => (
          <section key={group.id} aria-label={group.label}>
            {groups.length > 1 && <h4 className="project-nav-org">{group.label}</h4>}
            {group.rows.map(({ project, sessions }) => (
              <ProjectNavItem
                key={project.id}
                project={project}
                sessions={sessions}
                showAll={!!expanded[project.id] || !!query}
                canFold={!query}
                archived={archived}
                sessionId={sessionId}
                onOpen={onOpen}
                onOpenProject={onOpenProject}
                onToggle={() => setExpanded((v) => ({ ...v, [project.id]: !v[project.id] }))}
                onRemove={() => {
                  setError("");
                  setRemoving(project);
                }}
                row={(s) => (
                  <NavSessionRow
                    key={s.id}
                    row={s}
                    current={s.id === sessionId}
                    path={projects.find((p) => p.id === s.projectId)?.path ?? undefined}
                    bot={
                      s.kind === "bot-task" && s.botId
                        ? bots.find((x) => x.id === s.botId)
                        : undefined
                    }
                    archivedMode={archived}
                    checked={selectedRows.some((row) => row.id === s.id)}
                    eligible={eligible.some((row) => row.id === s.id)}
                    deleting={deleting}
                    onOpen={onOpen}
                    onError={setError}
                    onSelect={selectSession}
                  />
                )}
              />
            ))}
          </section>
        ))}
      </div>
      <ErrorLine>{error}</ErrorLine>
      <footer>
        <Button variant="ghost" size="xs" onClick={() => setArchived((v) => !v)}>
          {archived ? t("Show active chats", "활성 대화 보기") : t("Archived chats", "보관한 대화")}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!nativeWorkspace}
          aria-label={t("Connect project", "프로젝트 연결")}
          onClick={() => (org === "all" ? setAdding(true) : void connect(org))}
        >
          <FolderPlus />
        </Button>
      </footer>
    </SideNavigator>
  );
}
