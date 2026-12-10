import { attempt } from "@/lib/attempt";
import { perWorkspace, sameRows, useBots, useSyncedProjects, useWorkspaceSelect } from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { type OrganizationTag, PERSONAL, visibleIn } from "@/lib/orgs";
import { projectGroups } from "@/lib/project-navigation";
import { signals } from "@/lib/signals";
import { useWorkspaceError } from "@/lib/use-workspace";
import { type Project, call, nativeWorkspace } from "@/lib/workspace";
import { workspaceLoaded, workspaceStore } from "@/lib/workspace-store";
import {
  Archive,
  ArchiveRestore,
  Clock3,
  Folder,
  FolderPlus,
  LoaderCircle,
  Plus,
  Search,
  Unplug,
} from "lucide-react";
import { useEffect, useState } from "react";
import { pickFolder } from "../features/workspace/api";
import { AgentMark } from "./agent-mark";
import { BotAvatar, normalizeAvatar } from "./bot-avatar";
import { OrganizationTagSelect } from "./organization-tag-select";
import type { WorkSeed } from "./project-workspace";
import { SideNavigator } from "./side-navigator";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { MenuButton } from "./ui/rows";
const navRows = perWorkspace((data) => {
  const at = new Map(data.sessions.map((s) => [s.id, Date.parse(s.updatedAt) || 0]));
  const rank = new Map(
    data.sessions
      .filter((s) => s.kind !== "bot-chat")
      .sort((a, b) => (at.get(b.id) ?? 0) - (at.get(a.id) ?? 0) || a.id.localeCompare(b.id))
      .map((s, i) => [s.id, i]),
  );
  return data.sessions.map((s) => ({
    id: s.id,
    projectId: s.projectId,
    title: s.title,
    provider: s.provider,
    kind: s.kind,
    botId: s.botId,
    status: s.status,
    archived: !!s.archived,
    queued: !!s.followUps?.length,
    rank: rank.get(s.id) ?? -1,
  }));
});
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
        await workspaceStore.refresh();
        signals.workspaceChange.send();
        setRemoving(null);
      },
      (e) => {
        setError(errorMessage(e, "프로젝트 작업을 마치지 못했어요."));
      },
      () => {
        setRemovingBusy(false);
      },
    );
  }
  const [adding, setAdding] = useState(false);
  const [tag, setTag] = useState<OrganizationTag>(PERSONAL);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const projects = useSyncedProjects();
  const rows = useWorkspaceSelect(navRows, sameRows);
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
  const grouping = projectGroups(projects);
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
        signals.sessionsDeleted.send(ids);
        signals.workspaceChange.send();
        await workspaceStore.refresh();
      },
      (e) => {
        setError(errorMessage(e, "프로젝트 작업을 마치지 못했어요."));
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
  async function archive(id: string, value: boolean) {
    await attempt(
      async () => {
        await call("manage_session", { sessionId: id, archived: value });
        await workspaceStore.refresh();
      },
      (e) => {
        setError(errorMessage(e, "프로젝트 작업을 마치지 못했어요."));
      },
    );
  }
  async function connect(target: string) {
    setAdding(false);
    return await attempt(
      async () => {
        const path = await pickFolder();
        if (typeof path !== "string") return;
        const p = await call<{ id: string }>("connect_project", { path, org: target });
        await workspaceStore.refresh();
        onOpenProject(p.id, path.split("/").pop() || "프로젝트");
      },
      (e) => {
        setError(errorMessage(e, "프로젝트 작업을 마치지 못했어요."));
      },
    );
  }
  return (
    <SideNavigator
      title="프로젝트"
      label="프로젝트와 대화"
      storageKey="t2e.project-nav.collapsed"
      actions={
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!nativeWorkspace}
          aria-label="프로젝트 추가"
          title="프로젝트 추가"
          onClick={() => (org === "all" ? setAdding(true) : void connect(org))}
        >
          <FolderPlus size={15} />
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
              <DialogTitle>보관한 대화 삭제</DialogTitle>
              <DialogDescription>
                선택한 대화 {selectedRows.length}개를 티투이에서 삭제할까요? 삭제한 대화는 복원할 수
                없어요. 프로젝트 파일·저장한 프로젝트 기억·원래 Claude와 Codex의 기록은 남아요.
              </DialogDescription>
              <ul className="archive-delete-list">
                {selectedRows.map((s) => (
                  <li key={s.id}>{s.title}</li>
                ))}
              </ul>
              {error && <p role="alert">{error}</p>}
              <div className="project-remove-actions">
                <Button variant="outline" disabled={deleting} onClick={() => setDeleteOpen(false)}>
                  취소
                </Button>
                <Button
                  disabled={deleting || !selectedRows.length}
                  onClick={() => void deleteSelected()}
                >
                  {deleting ? "삭제 중…" : `${selectedRows.length}개 삭제`}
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
              <DialogTitle>프로젝트 제거</DialogTitle>
              <DialogDescription>
                {removing?.name}을 티투이 목록에서 제거할까요? 실제 폴더와 대화 기록은 남아요. 같은
                폴더를 다시 연결하면 복원됩니다.
              </DialogDescription>
              {error && <p role="alert">{error}</p>}
              <div className="project-remove-actions">
                <Button variant="outline" disabled={removingBusy} onClick={() => setRemoving(null)}>
                  취소
                </Button>
                <Button disabled={removingBusy} onClick={() => void disconnect()}>
                  {removingBusy ? "제거 중…" : "프로젝트 제거"}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
          <Dialog open={adding} onOpenChange={setAdding}>
            <DialogContent>
              <DialogTitle>프로젝트 추가</DialogTitle>
              <DialogDescription>프로젝트에 붙일 태그를 선택하세요.</DialogDescription>
              <OrganizationTagSelect
                allowCreate
                value={tag}
                onChange={(value) => {
                  if (value !== "all") setTag(value);
                }}
              />
              <Button onClick={() => void connect(tag)}>폴더 선택</Button>
            </DialogContent>
          </Dialog>
        </>
      }
    >
      <label className="project-nav-search">
        <Search size={14} />
        <Input
          bare
          aria-label="프로젝트·대화 검색"
          placeholder="검색"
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
            {selectedRows.length === eligible.length && eligible.length ? "선택 해제" : "전체 선택"}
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
            선택 삭제{selectedRows.length ? ` (${selectedRows.length})` : ""}
          </Button>
        </div>
      )}
      <div className="project-nav-list">
        {grouping.roots
          .filter((p) => visibleIn(p.org, org))
          .map((p) => {
            const sessions = rows
              .filter(
                (s) =>
                  s.rank >= 0 && grouping.groupId(s.projectId) === p.id && s.archived === archived,
              )
              .sort((a, b) => a.rank - b.rank)
              .filter((s) => `${p.name} ${s.title}`.toLowerCase().includes(query.toLowerCase()));
            if (query && !sessions.length && !p.name.toLowerCase().includes(query.toLowerCase()))
              return null;
            return (
              <details key={p.id} open>
                <summary>
                  <Folder size={14} />
                  <MenuButton
                    className="project-nav-project"
                    onClick={(e) => {
                      e.preventDefault();
                      onOpenProject(p.id, p.name);
                    }}
                  >
                    {p.name}
                  </MenuButton>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`${p.name} 새 대화`}
                    onClick={(e) => {
                      e.preventDefault();
                      onOpen({
                        projectId: p.id,
                        provider: "claude",
                        prompt: "",
                        nonce: Date.now(),
                      });
                    }}
                  >
                    <Plus size={14} />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    aria-label={`${p.name} 프로젝트 제거`}
                    onClick={(e) => {
                      e.preventDefault();
                      setError("");
                      setRemoving(p);
                    }}
                  >
                    <Unplug size={14} />
                  </Button>
                </summary>
                {(expanded[p.id] || query
                  ? sessions
                  : sessions.filter((s, index) => index < 4 || s.id === sessionId)
                ).map((s) => (
                  <div
                    className={`project-nav-row ${s.id === sessionId ? "selected" : ""}`}
                    key={s.id}
                  >
                    {archived && (
                      <Checkbox
                        className="archive-session-checkbox"
                        checked={selectedRows.some((row) => row.id === s.id)}
                        disabled={deleting || !eligible.some((row) => row.id === s.id)}
                        onChange={(on) =>
                          setSelected((old) =>
                            on ? [...old, s.id] : old.filter((id) => id !== s.id),
                          )
                        }
                      >
                        <span className="sr-only">{s.title} 삭제 선택</span>
                      </Checkbox>
                    )}
                    <MenuButton
                      className="project-nav-session"
                      title={projects.find((project) => project.id === s.projectId)?.path}
                      aria-current={s.id === sessionId ? "page" : undefined}
                      onClick={() =>
                        onOpen({
                          projectId: s.projectId,
                          sessionId: s.id,
                          provider: s.provider,
                          prompt: "",
                          nonce: Date.now(),
                        })
                      }
                    >
                      <AgentMark provider={s.provider} />
                      <span>{s.title}</span>
                      {s.kind === "bot-task" &&
                        s.botId &&
                        (() => {
                          const b = bots.find((x) => x.id === s.botId);
                          return (
                            <BotAvatar
                              spec={normalizeAvatar(b?.avatar, s.botId)}
                              mood="idle"
                              size={16}
                              label={`${b?.name || "봇"} 봇의 작업`}
                            />
                          );
                        })()}
                    </MenuButton>
                    {s.status === "queued" ? (
                      <Clock3 size={13} aria-label="실행 대기" />
                    ) : s.status === "running" ? (
                      <LoaderCircle className="session-spinner" size={13} aria-label="실행 중" />
                    ) : s.status === "waiting" ? (
                      <i className="session-waiting" aria-label="확인 필요" />
                    ) : (
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        className="session-archive"
                        aria-label={s.archived ? `${s.title} 보관 해제` : `${s.title} 보관`}
                        onClick={() => void archive(s.id, !s.archived)}
                      >
                        {s.archived ? <ArchiveRestore size={13} /> : <Archive size={13} />}
                      </Button>
                    )}
                  </div>
                ))}
                {sessions.length > 4 && !query && (
                  <Button
                    variant="ghost"
                    size="xs"
                    className="project-nav-more"
                    aria-expanded={!!expanded[p.id]}
                    aria-label={`${p.name} 대화 ${expanded[p.id] ? "접기" : "더 보기"}`}
                    onClick={() => setExpanded((v) => ({ ...v, [p.id]: !v[p.id] }))}
                  >
                    {expanded[p.id] ? "접기" : "더 보기"}
                  </Button>
                )}
                {!sessions.length && (
                  <small>{archived ? "보관한 대화 없음" : "새 대화를 시작하세요"}</small>
                )}
              </details>
            );
          })}
      </div>
      {error && <p role="alert">{error}</p>}
      <footer>
        <Button variant="ghost" size="xs" onClick={() => setArchived((v) => !v)}>
          {archived ? "활성 대화 보기" : "보관한 대화"}
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!nativeWorkspace}
          aria-label="프로젝트 연결"
          onClick={() => (org === "all" ? setAdding(true) : void connect(org))}
        >
          <FolderPlus size={16} />
        </Button>
      </footer>
    </SideNavigator>
  );
}
