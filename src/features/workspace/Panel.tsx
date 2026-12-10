import { useEffect, useRef, useState } from "react";
import { readProfileSection } from "../../bridge/profile";
import { SideNavigator } from "../../components/shell/SideNavigator";
import { Icon } from "../../components/shell/SidebarIcon";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { attempt } from "../../lib/attempt";
import { publishArtifactScope } from "../artifacts/active-scope";
import { BotPanel } from "../bots/BotPanel";
import { BotManagement } from "../bots/Management";
import { BotRoster } from "../bots/Roster";
import { takePetDestination } from "../desktop-addons/pet-events";
import { BotNotices } from "../inbox/BotNotices";
import { TodayNotices } from "../inbox/TodayNotices";
import { useJobUpdates } from "../jobs/useJobUpdates";
import { Journal } from "../journal/Journal";
import type { GuideState, Language, RunnerId } from "../onboarding/model";
import { initialOwner } from "../organizations/policy";
import { visibleResource } from "../organizations/preferences";
import { usePrivacy } from "../organizations/preferences-store";
import { selectOrganization, useDirectory } from "../organizations/store";
import { ProjectOutputs } from "../storage/ProjectOutputs";
import { StorageNotice } from "../storage/StoragePanel";
import { TodayOverview } from "../today/Overview";
import { DailyReport, SavedRequests } from "../today/Requests";
import { ExternalConversations } from "./ExternalConversations";
import { ImportedFolders } from "./ImportedFolders";
import { Memories } from "./Memories";
import { ProjectAddDialog } from "./ProjectAddDialog";
import { ProjectNavGroup } from "./ProjectNavGroup";
import { StartComposer } from "./StartComposer";
import { Thread } from "./Thread";
import { WorkspacePanes } from "./WorkspacePanes";
import { type Bot, type Conversation, type Project, mutate, pickFolder, query } from "./api";
import { transferType } from "./panes";
import "./workspace.css";

type Creation = "project" | "bot" | "thread";
type View = "workspace" | "projects" | "bots" | "today";
export default function Panel({
  view = "workspace",
  language: displayLanguage,
}: { view?: View; language?: Language }) {
  const legacy = view === "workspace";
  const scoped = view === "projects" || view === "bots";
  const [link] = useState(() => new URLSearchParams(location.hash.split("?")[1]));
  const { directory, error: directoryError } = useDirectory();
  const [savedLanguage, languageSet] = useState<Language>(
    document.documentElement.lang === "ko" ? "ko" : "en",
  );
  const language = displayLanguage ?? savedLanguage;
  const [defaultRunner, setDefaultRunner] = useState<RunnerId>("claude");
  const [projects, setProjects] = useState<Project[]>([]);
  const [bots, setBots] = useState<Bot[]>([]);
  const [selection, selectSpace] = useState(
    link.get("space") ||
      (view === "projects" ? sessionStorage.getItem("t2e.last-project") : "") ||
      "today",
  );
  const [selectedThread, selectThread] = useState(link.get("thread") || "");
  const [threads, setThreads] = useState<Conversation[]>([]);
  const firstMessage = useRef<{ id: string; text: string } | null>(null);
  const [search, setSearch] = useState("");
  const [archived, setArchived] = useState(link.get("archived") === "true");
  const [revision, setRevision] = useState(0);
  const latest = useRef(0);
  function invalidate() {
    latest.current += 1;
    setRevision(latest.current);
  }
  useJobUpdates(invalidate);
  const [creation, create] = useState<Creation | null>(null);
  const [owner, setOwner] = useState("");
  const [value, setValue] = useState("");
  const [showMemories, setShowMemories] = useState(false);
  const [editMemory, setEditMemory] = useState<string | null>(null);
  const [confirmation, confirm] = useState<"disconnect" | "archive" | "delete" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const t = (en: string, ko: string) => (language === "ko" ? ko : en);
  const current = directory?.current ?? null;
  const privacy = usePrivacy();
  const [journalOpen, setJournalOpen] = useState(false);
  const [focusMessage, setFocusMessage] = useState<number | null>(() => {
    const id = Number(link.get("message"));
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  });
  const visibleProjects = projects.filter(
    (p) => directory && visibleResource(privacy, p.org) && (!current || p.org === current),
  );
  const visibleBots = bots.filter(
    (p) => directory && visibleResource(privacy, p.org, p.id) && (!current || p.org === current),
  );
  const selectedProject =
    view === "bots" ? undefined : visibleProjects.find((p) => p.id === selection);
  const selectedBot = view === "projects" ? undefined : visibleBots.find((p) => p.id === selection);
  const selectedSpace = selectedProject?.id ?? selectedBot?.id ?? (scoped ? "" : "today");
  const space = selectedSpace === "today" && current ? `today:${current}` : selectedSpace;
  const scopeOrg = selectedProject?.org ?? selectedBot?.org ?? current;
  const scopeProject = selectedProject?.id;
  useEffect(() => {
    publishArtifactScope(scopeOrg ? { organization: scopeOrg, project: scopeProject } : null);
    return () => publishArtifactScope(null);
  }, [scopeOrg, scopeProject]);
  const thread = threads.find((r) => r.id === selectedThread);
  useEffect(() => {
    let live = true;
    void readProfileSection<GuideState>("onboarding")
      .then((profile) => {
        if (live && profile?.runner) setDefaultRunner(profile.runner);
        if (live && profile?.language) languageSet(profile.language);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => {
    let live = true;
    void Promise.all([query<Project[]>({ kind: "projects" }), query<Bot[]>({ kind: "bots" })])
      .then(([p, b]) => {
        if (live && revision === latest.current) {
          setProjects(p);
          setBots(b);
        }
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [revision]);
  useEffect(() => {
    const follow = () => {
      const available = directory;
      if (!available) return;
      const target = takePetDestination();
      if (!target || (target.org && !available.organizations.some((o) => o.id === target.org)))
        return;
      void selectOrganization(target.org || null)
        .then(() => {
          selectSpace(target.space.startsWith("today") ? "today" : target.space);
          setArchived(false);
          setSearch("");
          selectThread(target.id);
        })
        .catch((e) => setError(String(e)));
    };
    follow();
    window.addEventListener("t2e:pet-destination", follow);
    return () => window.removeEventListener("t2e:pet-destination", follow);
  }, [directory]);
  const [loadedList, setLoadedList] = useState("");
  const listKey = JSON.stringify([space, search, archived]);
  useEffect(() => {
    let live = true;
    if (!space) return;
    void query<Conversation[]>({ kind: "threads", space, search, archived })
      .then((rows) => {
        if (live && revision === latest.current) {
          setThreads(rows);
          setLoadedList(listKey);
        }
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [space, search, archived, revision, listKey]);
  async function perform(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await work();
        invalidate();
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  function select(id: string) {
    if (view === "projects") sessionStorage.setItem("t2e.last-project", id);
    selectSpace(id);
    setShowMemories(false);
    setJournalOpen(false);
    setFocusMessage(null);
    selectThread("");
    setSearch("");
    setArchived(false);
    create(null);
    confirm(null);
    setEditMemory(null);
  }
  function start(kind: Creation) {
    create(kind);
    setValue("");
    setOwner(initialOwner(kind === "bot" ? "bot" : "project", current) ?? "personal");
  }
  async function save() {
    if (!creation) return;
    await perform(async () => {
      if (creation === "thread") {
        const { id } = await mutate<{ id: string }>({ kind: "newThread", space, title: value });
        setArchived(false);
        setSearch("");
        selectThread(id);
      } else {
        const request =
          creation === "bot"
            ? { kind: "newBot", name: value, org: owner }
            : { kind: "connectProject", path: value, org: owner };
        const { id } = await mutate<{ id: string }>(request);
        select(id);
      }
      create(null);
    });
  }
  useEffect(() => {
    function open(event: Event) {
      const name = (event as CustomEvent<string>).detail;
      if (name === "new") {
        create("thread");
        setValue("");
      }
      if (name === "journal" || name === "todo") setJournalOpen(true);
      if (name === "projects")
        document.querySelector<HTMLElement>('[data-shortcut="projects"]')?.focus();
    }
    window.addEventListener("t2e:workspace-command", open);
    return () => window.removeEventListener("t2e:workspace-command", open);
  }, []);
  const spaceName = selectedProject?.name ?? selectedBot?.name ?? t("Today", "오늘");
  const organizationPicker = (
    <Label>
      {t("Organization", "조직")}
      <Select
        value={current ?? ""}
        onChange={(e) => {
          select("today");
          void perform(() => selectOrganization(e.target.value || null).then(() => {}));
        }}
      >
        <option value="">{t("All organizations", "전체 조직")}</option>
        {directory?.organizations.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </Select>
    </Label>
  );
  const conversationButtons = (
    <div className="workspace-threads">
      {loadedList === listKey &&
        threads.map((r) => (
          <Button
            key={r.id}
            variant="ghost"
            draggable
            onDragStart={(e) => e.dataTransfer.setData(transferType, r.id)}
            aria-pressed={r.id === selectedThread}
            onClick={() => {
              setFocusMessage(null);
              selectThread(r.id);
              confirm(null);
            }}
          >
            {r.title}
          </Button>
        ))}
    </div>
  );
  const projectView = view === "projects";
  const scopeName = projectView ? t("Projects", "프로젝트") : t("Bots", "봇");
  const addLabel = projectView ? t("Add project", "프로젝트 추가") : t("Create bot", "봇 만들기");
  function connectFolder(org: string) {
    void perform(async () => {
      const path = await pickFolder();
      if (!path) return;
      const { id } = await mutate<{ id: string }>({ kind: "connectProject", path, org });
      select(id);
    });
  }
  function addScope() {
    if (!projectView) {
      select("");
      return;
    }
    if (current) connectFolder(current);
    else {
      start("project");
      setError("");
    }
  }
  function openDestination(origin: string, threadId: string) {
    const id = origin.startsWith("today") ? "today" : origin;
    const next =
      id === "today"
        ? "today"
        : visibleProjects.some((p) => p.id === id)
          ? "projects"
          : visibleBots.some((b) => b.id === id)
            ? "bots"
            : null;
    if (!legacy && next && next !== view) {
      location.assign(`#${next}?${new URLSearchParams({ space: id, thread: threadId })}`);
      return;
    }
    select(id);
    selectThread(threadId);
  }
  return (
    <div
      className={
        view === "bots"
          ? "project-shell bots-shell"
          : scoped
            ? "project-shell"
            : legacy
              ? "workspace"
              : "today-workspace"
      }
    >
      {scoped && (
        <SideNavigator
          title={scopeName}
          className={projectView ? "" : "bot-navigator"}
          label={
            projectView
              ? t("Projects and conversations", "프로젝트와 대화")
              : t("Bot list", "봇 목록")
          }
          storageKey={`t2e.${view}-nav.collapsed`}
          ko={language === "ko"}
          actions={
            <>
              <Button variant="ghost" title={addLabel} aria-label={addLabel} onClick={addScope}>
                <Icon name={projectView ? "FolderPlus" : "Plus"} size={15} />
                <span className="sr-only">{addLabel}</span>
              </Button>
              {!projectView && (
                <Button
                  variant="ghost"
                  title={t("Bot management", "봇 관리")}
                  aria-label={t("Bot management", "봇 관리")}
                  aria-pressed={!selectedBot}
                  onClick={() => {
                    if (selectedBot) {
                      setShowMemories(!showMemories);
                    } else select("");
                  }}
                >
                  <Icon name="Settings2" size={15} />
                </Button>
              )}
            </>
          }
        >
          {projectView ? (
            <>
              <label className="project-nav-search" htmlFor="project-nav-search">
                <Icon name="Search" size={14} />
                <Input
                  id="project-nav-search"
                  aria-label={t("Search projects and conversations", "프로젝트·대화 검색")}
                  placeholder={t("Search", "검색")}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
              <div className="project-nav-list">
                {visibleProjects.map((p) => (
                  <ProjectNavGroup
                    key={p.id}
                    project={p}
                    bots={visibleBots}
                    defaultRunner={defaultRunner}
                    selected={selectedSpace === p.id ? selectedThread : ""}
                    search={search}
                    archived={archived}
                    revision={revision}
                    ko={language === "ko"}
                    onProject={() => select(p.id)}
                    onNew={() => {
                      select(p.id);
                    }}
                    onRemove={() => {
                      select(p.id);
                      confirm("disconnect");
                    }}
                    onThread={(id) => {
                      select(p.id);
                      setArchived(archived);
                      selectThread(id);
                    }}
                    onArchive={(id) =>
                      void perform(async () => {
                        await mutate({ kind: "archiveThread", id, archived: !archived });
                        if (selectedThread === id) selectThread("");
                      })
                    }
                  />
                ))}
              </div>
              <footer>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setArchived(!archived);
                    selectThread("");
                  }}
                >
                  {archived
                    ? t("Active conversations", "활성 대화 보기")
                    : t("Archived conversations", "보관한 대화")}
                </Button>
                <Button
                  variant="ghost"
                  aria-label={t("Connect project", "프로젝트 연결")}
                  onClick={addScope}
                >
                  <Icon name="FolderPlus" size={16} />
                </Button>
              </footer>
            </>
          ) : (
            <div className="bot-navigator-body">
              <div className="bot-roster">
                <section aria-label={scopeName}>
                  {directory?.organizations.map((o) => {
                    const group = visibleBots.filter((b) => b.org === o.id);
                    return group.length ? (
                      <section key={o.id} className="bot-roster-group" aria-label={o.name}>
                        <h4>{o.name}</h4>
                        <BotRoster
                          compact
                          bots={group}
                          select={select}
                          selected={selectedSpace}
                          language={language}
                          onChange={invalidate}
                        />
                      </section>
                    ) : null;
                  })}
                </section>
              </div>
            </div>
          )}
        </SideNavigator>
      )}
      {legacy && (
        <aside aria-label={t("Workspace navigation", "작업 공간 탐색")}>
          <h2>{t("Workspace", "작업 공간")}</h2>
          {organizationPicker}
          <Button
            variant="ghost"
            aria-pressed={selectedSpace === "today"}
            onClick={() => select("today")}
          >
            {t("Today", "오늘")}
          </Button>
          <h3>{t("Projects", "프로젝트")}</h3>
          {visibleProjects.map((p) => (
            <Button
              key={p.id}
              variant="ghost"
              aria-pressed={p.id === selectedSpace}
              onClick={() => select(p.id)}
            >
              {p.name}
            </Button>
          ))}
          <Button data-shortcut="projects" variant="outline" onClick={() => start("project")}>
            {t("Connect folder", "폴더 연결")}
          </Button>
          <h3>{t("Bots", "봇")}</h3>
          <BotRoster
            bots={visibleBots}
            select={select}
            selected={selectedSpace}
            language={language}
            onChange={invalidate}
          />
          <Button variant="outline" onClick={() => start("bot")}>
            {t("Create bot", "봇 만들기")}
          </Button>
        </aside>
      )}
      <section
        className={
          view === "bots"
            ? "bots-shell-content"
            : scoped
              ? "project-desk terminal-desk project-workspace"
              : legacy
                ? "workspace-content"
                : "today-scroll"
        }
      >
        <div
          className={
            view === "bots" && !selectedBot
              ? "bot-overview-container"
              : scoped
                ? "desk-tab-contents"
                : view === "today"
                  ? "today-content"
                  : undefined
          }
        >
          {scoped && !selectedSpace ? (
            view === "bots" ? (
              !creation && (
                <BotManagement
                  ko={language === "ko"}
                  organizations={(directory?.organizations ?? [])
                    .filter((o) => !current || o.id === current)
                    .map((o) => o.id)}
                  onChange={invalidate}
                />
              )
            ) : (
              !creation && (
                <div className="project-panes">
                  <div className="desk-pane focused">
                    <div className="project-tab-empty">
                      <p>
                        {t(
                          "Select a project from the list on the left.",
                          "왼쪽 목록에서 프로젝트를 선택해 주세요.",
                        )}
                      </p>
                    </div>
                  </div>
                </div>
              )
            )
          ) : (
            <div className="work-project-heading">
              <div>
                {selectedProject && (
                  <p>
                    {directory?.organizations.find((o) => o.id === selectedProject.org)?.name} ·{" "}
                    {selectedProject.path}
                  </p>
                )}
                {view !== "today" && <h2>{spaceName}</h2>}
              </div>
            </div>
          )}
          {(error || directoryError) && <p role="alert">{error || directoryError}</p>}
          {selectedSpace && (
            <details
              className="session-management"
              open={legacy || (view === "bots" && showMemories) || undefined}
            >
              <summary>{t("Workspace tools", "작업 도구")}</summary>
              {view === "today" && organizationPicker}
              <Button
                variant="ghost"
                aria-expanded={journalOpen}
                onClick={() => setJournalOpen((v) => !v)}
              >
                {t("Journal and tasks", "일지와 할 일")}
              </Button>
              {journalOpen && (
                <Journal
                  key={space}
                  org={selectedProject?.org ?? selectedBot?.org ?? current}
                  project={selectedProject?.id}
                  ko={language === "ko"}
                  onOpen={(origin, thread, archived, message) => {
                    if (
                      !origin.startsWith("today") &&
                      ![...visibleProjects, ...visibleBots].some((item) => item.id === origin)
                    ) {
                      setError(
                        t(
                          "This conversation is unavailable in this view.",
                          "현재 범위에서 열 수 없는 대화예요.",
                        ),
                      );
                      return;
                    }
                    void perform(async () => {
                      if (origin.startsWith("today"))
                        await selectOrganization(
                          origin.startsWith("today:") ? origin.slice(6) : null,
                        );
                      openDestination(origin, thread);
                      setArchived(archived);
                      setFocusMessage(message);
                    });
                  }}
                />
              )}

              {(selectedBot || (selectedSpace === "today" && current)) && (
                <BotPanel
                  key={`bot-settings:${selectedBot?.id ?? current}`}
                  org={selectedBot?.org ?? current ?? ""}
                  bot={selectedBot}
                  projects={visibleProjects}
                  language={language}
                  onChange={invalidate}
                />
              )}
              {selectedSpace === "today" && current && (
                <SavedRequests key={`saved:${current}`} org={current} language={language} />
              )}
              {selectedBot && (
                <BotNotices
                  key={`inbox:${selectedBot.id}`}
                  bot={selectedBot.id}
                  org={selectedBot.org}
                  language={language}
                  onOpen={(id) => {
                    setSearch("");
                    setArchived(false);
                    selectThread(id);
                    invalidate();
                  }}
                />
              )}
              {selectedBot && (
                <DailyReport
                  key={selectedBot.id}
                  org={selectedBot.org}
                  bot={selectedBot.id}
                  language={language}
                />
              )}
              {selectedProject && (
                <ExternalConversations
                  key={`external-${selectedProject.id}`}
                  project={selectedProject.id}
                  ko={language === "ko"}
                  onChange={invalidate}
                />
              )}
              {selectedProject && (
                <ProjectOutputs
                  key={selectedProject.id}
                  project={selectedProject.id}
                  language={language}
                />
              )}
              {selectedProject && (
                <div>
                  <span>{selectedProject.path}</span>{" "}
                  <Button variant="ghost" onClick={() => confirm("disconnect")}>
                    {t("Disconnect folder", "폴더 연결 해제")}
                  </Button>
                </div>
              )}
              {selectedProject && (
                <>
                  <Button
                    variant="ghost"
                    aria-expanded={showMemories}
                    onClick={() => setShowMemories((v) => !v)}
                  >
                    {t("Project memory", "프로젝트 기억")}
                  </Button>
                  {showMemories && (
                    <Memories
                      key={selectedProject.id}
                      space={selectedProject.id}
                      ko={language === "ko"}
                    />
                  )}
                </>
              )}
              {selectedBot && (
                <Button variant="ghost" onClick={() => setEditMemory(selectedBot.memory)}>
                  {t("Edit bot memory", "봇 기억 수정")}
                </Button>
              )}
              {selectedBot && editMemory !== null && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void perform(async () => {
                      await mutate({ kind: "botMemory", id: selectedBot.id, text: editMemory });
                      setEditMemory(null);
                    });
                  }}
                >
                  <Label>
                    {t("Bot memory", "봇 기억")}
                    <Textarea value={editMemory} onChange={(e) => setEditMemory(e.target.value)} />
                  </Label>
                  <Button disabled={busy} type="submit">
                    {t("Save memory", "기억 저장")}
                  </Button>
                  <Button variant="ghost" onClick={() => setEditMemory(null)}>
                    {t("Cancel", "취소")}
                  </Button>
                </form>
              )}
            </details>
          )}
          {selectedSpace === "today" && directory && (legacy || !selectedThread) && (
            <>
              <TodayOverview
                key={JSON.stringify([current, privacy])}
                organization={current}
                language={language}
                revision={revision}
                onOpen={(origin, thread) => {
                  if (origin.startsWith("today")) {
                    void selectOrganization(origin.startsWith("today:") ? origin.slice(6) : null)
                      .then(() => {
                        select("today");
                        selectThread(thread);
                      })
                      .catch((e) => setError(String(e)));
                  } else {
                    openDestination(origin, thread);
                  }
                }}
              />
              <TodayNotices directory={directory} language={language} />
            </>
          )}
          {selectedSpace === "today" && (
            <StorageNotice
              language={language}
              onOpen={() =>
                window.dispatchEvent(
                  new CustomEvent("t2e:maintenance", { detail: { kind: "storage" } }),
                )
              }
            />
          )}
          {legacy && creation === "project" && owner && visibleResource(privacy, owner) && (
            <ImportedFolders
              key={owner}
              org={owner}
              ko={language === "ko"}
              saved={(id) => {
                select(id);
                invalidate();
              }}
            />
          )}
          {projectView && creation === "project" && (
            <ProjectAddDialog
              ko={language === "ko"}
              orgs={directory?.organizations ?? []}
              owner={owner}
              onOwner={setOwner}
              busy={busy}
              error={error}
              onPick={() => connectFolder(owner)}
              onClose={() => create(null)}
            />
          )}
          {creation && !(projectView && creation === "project") && (
            <form
              className="workspace-form"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <Label>
                {creation === "project" ? t("Folder path", "폴더 경로") : t("Name", "이름")}
                <Input required value={value} onChange={(e) => setValue(e.target.value)} />
              </Label>
              {creation === "project" && (
                <Button
                  variant="outline"
                  onClick={() =>
                    void perform(async () => {
                      const path = await pickFolder();
                      if (path) setValue(path);
                    })
                  }
                >
                  {t("Choose folder…", "폴더 선택…")}
                </Button>
              )}
              {creation !== "thread" && !legacy && !current && (
                <fieldset className="project-org-tags">
                  <legend>{t("Owner", "소속")}</legend>
                  {directory?.organizations.map((o) => (
                    <label key={o.id} htmlFor={`project-owner-${o.id}`}>
                      <Input
                        id={`project-owner-${o.id}`}
                        type="radio"
                        name="scope-owner"
                        checked={owner === o.id}
                        onChange={() => setOwner(o.id)}
                      />
                      {o.name}
                    </label>
                  ))}
                </fieldset>
              )}
              {creation !== "thread" && legacy && (
                <Label>
                  {t("Owner", "소속")}
                  <Select value={owner} onChange={(e) => setOwner(e.target.value)}>
                    {directory?.organizations.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </Select>
                </Label>
              )}
              <Button type="submit" disabled={busy || !value.trim()}>
                {t("Save", "저장")}
              </Button>
              <Button variant="ghost" onClick={() => create(null)}>
                {t("Cancel", "취소")}
              </Button>
            </form>
          )}
          {selectedProject && !selectedThread && !creation && (
            <div className="chat-start">
              <img className="project-greeting-avatar" src="/brand/momo-face-128.webp" alt="T2E" />
              <h3>
                {language === "ko"
                  ? `${selectedProject.name}에서 무엇을 할까요?`
                  : `What would you like to do in ${selectedProject.name}?`}
              </h3>
            </div>
          )}
          {selectedSpace && (
            <div className="workspace-toolbar">
              {!scoped && (
                <Input
                  aria-label={t("Search conversations", "대화 검색")}
                  placeholder={t("Search conversations", "대화 검색")}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              )}
              <Button
                variant="outline"
                aria-pressed={archived}
                disabled={busy}
                onClick={() => {
                  setArchived(!archived);
                  selectThread("");
                }}
              >
                {t("Archived", "보관함")}
              </Button>
              <Button
                disabled={busy || !directory}
                onClick={() => (projectView ? select(selectedSpace) : start("thread"))}
              >
                {t("New conversation", "새 대화")}
              </Button>
            </div>
          )}
          {(!scoped || view === "bots") && conversationButtons}
          {!legacy && selectedSpace && directory && !selectedThread && !archived && !creation && (
            <StartComposer
              key={space}
              space={space}
              ko={language === "ko"}
              onStart={(id, text) => {
                firstMessage.current = { id, text };
                setSearch("");
                selectThread(id);
                invalidate();
              }}
            />
          )}
          {loadedList === listKey && thread && (
            <>
              <div className="workspace-toolbar">
                <h3>{thread.title}</h3>
                <Button variant="ghost" onClick={() => confirm(archived ? "delete" : "archive")}>
                  {archived ? t("Delete", "삭제") : t("Archive", "보관")}
                </Button>
                {archived && (
                  <Button
                    onClick={() =>
                      void perform(async () => {
                        await mutate({ kind: "archiveThread", id: thread.id, archived: false });
                        selectThread("");
                      })
                    }
                  >
                    {t("Restore", "복원")}
                  </Button>
                )}
              </div>
              <WorkspacePanes
                key={listKey}
                current={thread.id}
                conversations={threads}
                ko={language === "ko"}
                onSelect={selectThread}
              >
                {(paneId) => (
                  <Thread
                    takeFirstMessage={() => {
                      if (firstMessage.current?.id !== paneId) return null;
                      const text = firstMessage.current.text;
                      firstMessage.current = null;
                      return text;
                    }}
                    today={selectedSpace === "today"}
                    bot={selectedBot}
                    hasBots={visibleBots.some((b) => b.org === current)}
                    key={paneId}
                    id={paneId}
                    archived={archived}
                    language={language}
                    organization={selectedProject?.org ?? selectedBot?.org ?? current}
                    project={selectedProject?.id}
                    onRename={() => invalidate()}
                    projects={visibleProjects}
                    onOpen={(destination, id) => {
                      openDestination(destination, id);
                    }}
                    focusMessage={paneId === thread.id ? focusMessage : null}
                  />
                )}
              </WorkspacePanes>
            </>
          )}
          {confirmation && (
            <fieldset>
              <legend>{t("Confirm change", "변경 확인")}</legend>
              <p>
                {confirmation === "disconnect"
                  ? t(
                      "Disconnect this project? Its folder will remain on disk.",
                      "프로젝트 연결을 해제할까요? 폴더는 디스크에 보존돼요.",
                    )
                  : confirmation === "delete"
                    ? t(
                        "Permanently delete this archived conversation?",
                        "보관한 대화를 영구 삭제할까요?",
                      )
                    : t("Archive this conversation?", "이 대화를 보관할까요?")}
              </p>
              <Button
                onClick={() =>
                  void perform(async () => {
                    if (confirmation === "disconnect" && selectedProject) {
                      await mutate({ kind: "disconnectProject", id: selectedProject.id });
                      select("today");
                    } else if (thread) {
                      await mutate(
                        confirmation === "archive"
                          ? { kind: "archiveThread", id: thread.id, archived: true }
                          : { kind: "deleteThread", id: thread.id },
                      );
                      selectThread("");
                    }
                    confirm(null);
                  })
                }
                disabled={busy}
              >
                {t("Confirm", "확인")}
              </Button>
              <Button variant="ghost" onClick={() => confirm(null)}>
                {t("Cancel", "취소")}
              </Button>
            </fieldset>
          )}
        </div>
      </section>
    </div>
  );
}
