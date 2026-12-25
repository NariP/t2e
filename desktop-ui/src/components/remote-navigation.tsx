import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { type Org, OrganizationName, organizationName, useOrganizations } from "@/lib/orgs";
import type { Project, Session, Workspace } from "@/lib/workspace";
import {
  Bell,
  BookOpen,
  Bot,
  CalendarDays,
  ChevronRight,
  Code,
  Folder,
  Image,
  LogOut,
  Menu,
  MessageSquare,
  NotebookPen,
  Plus,
  Repeat,
  Rocket,
  SquarePlus,
  X,
} from "lucide-react";
import { useState } from "react";
import { BotAvatar, normalizeAvatar } from "./bot-avatar";
import { BotRoster } from "./bot-roster";
import { ImportantNoticeBadge } from "./today-notices";
import { Button } from "./ui/button";
import { Dialog, DialogClose, DialogDrawer, DialogTitle, DialogTrigger } from "./ui/dialog";
import { MenuButton } from "./ui/rows";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";
import type { useHomeScreenInstall } from "./use-home-screen-install";
import type { useRemoteTheme } from "./use-remote-theme";

const tools = [
  { id: "create", label: "생성 현황", icon: Image },
  { id: "artifacts", label: "결과물", icon: Image },
  { id: "code", label: "코드 보기", icon: Code },
  { id: "memory", label: "메모리", icon: BookOpen },
  { id: "bots", label: "봇", icon: Bot },
  { id: "inbox", label: "알림함", icon: Bell },
  { id: "deployments", label: "배포", icon: Rocket },
  { id: "journal", label: "일지·할 일", icon: NotebookPen },
  { id: "routines", label: "루틴", icon: Repeat },
];
type Props = {
  theme: ReturnType<typeof useRemoteTheme>;
  data: Workspace;
  project?: Project;
  session?: Session;
  page: string;
  name: string;
  execute: boolean;
  busy: boolean;
  onConversation: (project: Project, session?: Session) => void;
  onPage: (id: string) => void;
  onBot: (id: string) => void;
  botId?: string;
  home: ReturnType<typeof useHomeScreenInstall>;
  onLogout: () => void;
};
function scopeLabel(t: Text, orgs: Org[], project?: Project) {
  if (!project) return "티투이";
  if (project.assistant && project.org === "all") return "오늘";
  return [organizationName(project.org, t, orgs), project.name].join(" / ");
}

function byLatestUpdate(a: Session, b: Session) {
  return b.updatedAt.localeCompare(a.updatedAt);
}
export function RemoteNavigation({
  theme,
  data,
  project,
  session,
  page,
  name,
  execute,
  busy,
  onConversation,
  onPage,
  onBot,
  botId,
  home,
  onLogout,
}: Props) {
  const t = useText();
  const [open, setOpen] = useState(false);
  const [installError, setInstallError] = useState(false);
  const conversationTitle = project ? "새 대화" : "내 대화";
  const heading =
    page === "work"
      ? session?.title || conversationTitle
      : tools.find((item) => item.id === page)?.label;
  const today = data.projects.find((p) => p.assistant && p.id === "today");
  const todaySession =
    today &&
    data.sessions
      .filter((s) => s.projectId === today.id && !s.archived && !s.kind)
      .sort(byLatestUpdate)[0];
  const scope = scopeLabel(t, useOrganizations(), project);
  const closeAfter = (action: () => void) => {
    action();
    setOpen(false);
  };
  function conversations(p: Project) {
    const rows = data.sessions
      .filter((s) => s.projectId === p.id && !s.archived && s.kind !== "bot-chat")
      .sort(byLatestUpdate);
    return (
      <details key={p.id} className="remote-folder" open={p.id === project?.id || undefined}>
        <summary>
          <ChevronRight size={14} />
          <Folder size={16} />
          <span>{p.name}</span>
        </summary>
        {rows.map((s) => (
          <MenuButton
            size="lg"
            key={s.id}
            aria-current={page === "work" && s.id === session?.id ? "page" : undefined}
            onClick={() => closeAfter(() => onConversation(p, s))}
          >
            <MessageSquare size={14} />
            <span>{s.title}</span>
            {s.kind === "bot-task" && s.botId && (
              <BotAvatar
                spec={normalizeAvatar(data.bots?.find((b) => b.id === s.botId)?.avatar, s.botId)}
                mood="idle"
                size={16}
                label="봇의 작업"
              />
            )}
          </MenuButton>
        ))}
        {!rows.length && <small>아직 대화가 없어요.</small>}
        {!execute && !rows.length && (
          <MenuButton size="lg" onClick={() => closeAfter(() => onConversation(p))}>
            열기
          </MenuButton>
        )}
        {execute && (
          <MenuButton size="lg" onClick={() => closeAfter(() => onConversation(p))}>
            <Plus size={15} />새 대화
          </MenuButton>
        )}
      </details>
    );
  }
  const projects = data.projects.filter((p) => !p.assistant);
  const visibleTools = project || session ? tools : tools.filter((t) => t.id !== "code");
  return (
    <header className="remote-topbar">
      <div className="remote-heading">
        <small>{scope}</small>
        <h1>{heading}</h1>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button
            variant="ghost"
            size="icon-lg"
            className="remote-menu-icon"
            disabled={busy}
            aria-label="메뉴 열기"
          >
            <Menu />
          </Button>
        </DialogTrigger>
        <DialogDrawer className="remote-drawer">
          <DialogTitle className="sr-only">티투이 메뉴</DialogTitle>
          <div className="remote-drawer-brand">
            <img src="/brand/t2e-face-128.webp" alt="티투이" />
            <DialogClose asChild>
              <Button
                variant="ghost"
                size="icon-lg"
                className="remote-menu-icon"
                aria-label="메뉴 닫기"
              >
                <X />
              </Button>
            </DialogClose>
          </div>
          <nav aria-label="티투이 메뉴">
            <section>
              <h2>오늘</h2>
              {today && (
                <MenuButton
                  size="lg"
                  aria-current={page === "work" && project?.id === today.id ? "page" : undefined}
                  onClick={() => closeAfter(() => onConversation(today, todaySession))}
                >
                  <CalendarDays size={16} />
                  오늘 대화
                  <ImportantNoticeBadge />
                </MenuButton>
              )}
              {!today && <small>오늘을 쓰려면 모든 조직을 공유해 다시 연결해 주세요</small>}
            </section>
            {!!data.bots?.some((b) => b.status === "active" || b.status === "paused") && (
              <section className="remote-bots">
                <BotRoster
                  selected={page === "bots" ? botId : undefined}
                  onOpen={(id) => closeAfter(() => onBot(id))}
                />
              </section>
            )}
            <section>
              <h2>프로젝트</h2>
              {[...new Set(projects.map((p) => p.org))].map((org) => (
                <div key={org}>
                  <h3>
                    <OrganizationName id={org} />
                  </h3>
                  {projects.filter((p) => p.org === org).map(conversations)}
                </div>
              ))}
            </section>
            <section>
              {visibleTools.map(({ id, label, icon: Icon }) => (
                <MenuButton
                  size="lg"
                  key={id}
                  aria-current={page === id ? "page" : undefined}
                  onClick={() => closeAfter(() => onPage(id))}
                >
                  <Icon />
                  {label}
                </MenuButton>
              ))}
            </section>
            <section className="remote-theme">
              <h2 id="remote-theme-label">화면 테마</h2>
              <Tabs
                value={theme.preference}
                onValueChange={(value) => theme.select(value as typeof theme.preference)}
              >
                <TabsList aria-label="테마">
                  {(
                    [
                      ["system", "기기 설정"],
                      ["light", "라이트"],
                      ["dark", "다크"],
                    ] as const
                  ).map(([value, label]) => (
                    <TabsTrigger key={value} value={value}>
                      {label}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            </section>
            {home.available && (
              <section>
                <MenuButton
                  size="lg"
                  onClick={() => {
                    setInstallError(false);
                    void home.install().catch(() => setInstallError(true));
                  }}
                >
                  <SquarePlus />홈 화면에 추가
                </MenuButton>
              </section>
            )}
            {installError && (
              <ErrorLine>설치 창을 열 수 없어요. 페이지를 새로고침해 주세요.</ErrorLine>
            )}
          </nav>
          <footer>
            <small>
              {name}
              {!execute && " · 조회 전용"}
            </small>
            <MenuButton size="lg" disabled={busy} onClick={() => closeAfter(onLogout)}>
              <LogOut size={15} />
              연결 해제
            </MenuButton>
          </footer>
        </DialogDrawer>
      </Dialog>
    </header>
  );
}
