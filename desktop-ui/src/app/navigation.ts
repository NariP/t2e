import { type ALL, type OrganizationTag, isTag } from "@/lib/orgs";
import { readStored } from "@/lib/stored";
import type { Text } from "@/lib/translation";
import { useWindowEvent } from "@/lib/use-event";
import {
  Bot,
  ChartPie,
  ClipboardList,
  Cloud,
  FolderOpen,
  Globe,
  type Inbox,
  Layers2,
  Mail,
  MessageSquare,
  Plug,
  RefreshCw,
  Sparkles,
  Vault,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

export type Page =
  | "deployments"
  | "connectors"
  | "providers"
  | "journal"
  | "skills"
  | "routines"
  | "bots"
  | "browser"
  | "vault"
  | "projects"
  | "home"
  | "tasks"
  | "inbox"
  | "usage"
  | "connections";
export type Org = typeof ALL | OrganizationTag;
export type Task = {
  id: string;
  text: string;
  org: Exclude<Org, "all">;
  agent: string;
  createdAt: string;
  state: "draft" | "done";
};
type NavItem = { id: Page; label: string; icon: typeof Inbox };
export function navItems(t: Text): NavItem[] {
  return [
    { id: "home", label: t("Today", "오늘"), icon: Layers2 },
    { id: "bots", label: t("Bots", "봇"), icon: Bot },
    { id: "projects", label: t("Projects", "프로젝트"), icon: FolderOpen },
    { id: "journal", label: t("Journal & To-dos", "일지·투두"), icon: ClipboardList },
    { id: "tasks", label: t("My work", "나의 작업"), icon: MessageSquare },
    { id: "inbox", label: t("Inbox", "알림함"), icon: Mail },
    { id: "deployments", label: t("Deployment dashboard", "배포 대시보드"), icon: Cloud },
    { id: "routines", label: t("Routines", "루틴"), icon: RefreshCw },
    { id: "skills", label: t("Manage skills", "스킬 관리"), icon: Sparkles },
    { id: "usage", label: t("Usage", "사용량"), icon: ChartPie },
    { id: "vault", label: t("Accounts & Vault", "계정·금고"), icon: Vault },
    { id: "connectors", label: t("Connectors", "커넥터"), icon: Plug },
    { id: "browser", label: t("Browser", "브라우저"), icon: Globe },
  ];
}
export const navPages: Page[] = navItems((en) => en).map((item) => item.id);
export const secondaryPages: Page[] = [
  "journal",
  "deployments",
  "routines",
  "skills",
  "vault",
  "connectors",
];
export function navGroups(t: Text): { id: string; label: string; pages: Page[] }[] {
  return [
    { id: "workspace", label: t("Workspace", "작업 공간"), pages: ["home", "projects"] },
    { id: "bots", label: t("Bots", "봇"), pages: ["bots"] },
    {
      id: "activity",
      label: t("Notifications & Usage", "알림과 사용량"),
      pages: ["journal", "inbox", "usage"],
    },
    {
      id: "tools",
      label: t("Work tools", "작업 도구"),
      pages: ["deployments", "routines", "skills"],
    },
    {
      id: "accounts",
      label: t("Accounts & connections", "계정과 연결"),
      pages: ["vault", "connectors"],
    },
  ];
}
export function sidebarSections(t: Text) {
  const groups = navGroups(t);
  return [
    { id: "sidebar-primary-nav", label: t("Workspace", "작업 공간"), groups: groups.slice(0, 2) },
    {
      id: "sidebar-secondary-nav",
      label: t("Tools & connections", "도구와 연결"),
      groups: groups.slice(2),
    },
  ];
}
export function vaultTabs(t: Text) {
  return [
    { id: "accounts", label: t("Sign-in accounts", "로그인 계정") },
    { id: "secrets", label: t("API keys & passwords", "API 키·비밀번호") },
    { id: "connections", label: t("AI connections", "AI 연결") },
  ];
}
export function getTasks(): Task[] {
  try {
    const value: unknown = JSON.parse(readStored("my-agent.tasks") ?? "[]");
    return Array.isArray(value)
      ? value.filter(
          (t): t is Task =>
            !!t &&
            typeof t.id === "string" &&
            typeof t.text === "string" &&
            isTag(t.org) &&
            ["draft", "done"].includes(t.state),
        )
      : [];
  } catch {
    return [];
  }
}

export function getInitialPage(target: string): Page {
  if (target === "today" || target === "browser") return "home";
  if (target === "connections") return "connections";
  return navPages.find((id) => id === target) ?? "home";
}

export function usePageLinks(
  page: Page,
  setPage: (page: Page) => void,
  openPanel: (panel: "browser" | "create") => void,
) {
  const show = useEffectEvent(() => openPanel("create"));
  const [legacyStudio] = useState(() => location.hash === "#studio");
  useEffect(() => {
    if (!legacyStudio) return;
    const timer = window.setTimeout(() => show(), 0);
    return () => window.clearTimeout(timer);
  }, [legacyStudio]);
  useWindowEvent("hashchange", () => {
    const target = location.hash.slice(1);
    if (target === "studio") {
      setPage("home");
      history.replaceState(history.state, "", "#today");
      window.setTimeout(() => openPanel("create"), 0);
    } else if (target === "browser") openPanel("browser");
    else if (target === "today" || target === "home") setPage("home");
    else if (target === "connections") setPage("connections");
    else {
      const next = navPages.find((id) => id === target);
      if (next) setPage(next);
    }
  });
  useEffect(() => {
    const next = page === "home" ? "today" : page;
    if (location.hash.slice(1) !== next) history.replaceState(history.state, "", `#${next}`);
  }, [page]);
}
