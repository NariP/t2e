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

const toolsFor = (t: Text) => [
  { id: "create", label: t("Creation status", "생성 현황"), icon: Image },
  { id: "artifacts", label: t("Output", "결과물"), icon: Image },
  { id: "code", label: t("View code", "코드 보기"), icon: Code },
  { id: "memory", label: t("Memory", "메모리"), icon: BookOpen },
  { id: "bots", label: t("Bots", "봇"), icon: Bot },
  { id: "inbox", label: t("Inbox", "알림함"), icon: Bell },
  { id: "deployments", label: t("Deployments", "배포"), icon: Rocket },
  { id: "journal", label: t("Journal · To-do", "일지·할 일"), icon: NotebookPen },
  { id: "routines", label: t("Routines", "루틴"), icon: Repeat },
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
  if (!project) return t("T2E", "티투이");
  if (project.assistant && project.org === "all") return t("Today", "오늘");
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
  const tools = toolsFor(t);
  const conversationTitle = project ? t("New chat", "새 대화") : t("My chats", "내 대화");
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
                label={t("Bot task", "봇의 작업")}
              />
            )}
          </MenuButton>
        ))}
        {!rows.length && <small>{t("No chats yet.", "아직 대화가 없어요.")}</small>}
        {!execute && !rows.length && (
          <MenuButton size="lg" onClick={() => closeAfter(() => onConversation(p))}>
            {t("Open", "열기")}
          </MenuButton>
        )}
        {execute && (
          <MenuButton size="lg" onClick={() => closeAfter(() => onConversation(p))}>
            <Plus size={15} />
            {t("New chat", "새 대화")}
          </MenuButton>
        )}
      </details>
    );
  }
  const projects = data.projects.filter((p) => !p.assistant);
  const visibleTools = project || session ? tools : tools.filter((tool) => tool.id !== "code");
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
            aria-label={t("Open menu", "메뉴 열기")}
          >
            <Menu />
          </Button>
        </DialogTrigger>
        <DialogDrawer className="remote-drawer">
          <DialogTitle className="sr-only">{t("T2E menu", "티투이 메뉴")}</DialogTitle>
          <div className="remote-drawer-brand">
            <img src="/brand/t2e-face-128.webp" alt={t("T2E", "티투이")} />
            <DialogClose asChild>
              <Button
                variant="ghost"
                size="icon-lg"
                className="remote-menu-icon"
                aria-label={t("Close menu", "메뉴 닫기")}
              >
                <X />
              </Button>
            </DialogClose>
          </div>
          <nav aria-label={t("T2E menu", "티투이 메뉴")}>
            <section>
              <h2>{t("Today", "오늘")}</h2>
              {today && (
                <MenuButton
                  size="lg"
                  aria-current={page === "work" && project?.id === today.id ? "page" : undefined}
                  onClick={() => closeAfter(() => onConversation(today, todaySession))}
                >
                  <CalendarDays size={16} />
                  {t("Today's chat", "오늘 대화")}
                  <ImportantNoticeBadge />
                </MenuButton>
              )}
              {!today && (
                <small>
                  {t(
                    "To use Today, share all organizations and connect again",
                    "오늘을 쓰려면 모든 조직을 공유해 다시 연결해 주세요",
                  )}
                </small>
              )}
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
              <h2>{t("Projects", "프로젝트")}</h2>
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
              <h2 id="remote-theme-label">{t("Screen theme", "화면 테마")}</h2>
              <Tabs
                value={theme.preference}
                onValueChange={(value) => theme.select(value as typeof theme.preference)}
              >
                <TabsList aria-label={t("Theme", "테마")}>
                  {(
                    [
                      ["system", t("Device", "기기 설정")],
                      ["light", t("Light", "라이트")],
                      ["dark", t("Dark", "다크")],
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
                  <SquarePlus />
                  {t("Add to Home Screen", "홈 화면에 추가")}
                </MenuButton>
              </section>
            )}
            {installError && (
              <ErrorLine>
                {t(
                  "Couldn't open the install prompt. Reload the page.",
                  "설치 창을 열 수 없어요. 페이지를 새로고침해 주세요.",
                )}
              </ErrorLine>
            )}
          </nav>
          <footer>
            <small>
              {name}
              {!execute && t(" · View only", " · 조회 전용")}
            </small>
            <MenuButton size="lg" disabled={busy} onClick={() => closeAfter(onLogout)}>
              <LogOut size={15} />
              {t("Disconnect", "연결 해제")}
            </MenuButton>
          </footer>
        </DialogDrawer>
      </Dialog>
    </header>
  );
}
