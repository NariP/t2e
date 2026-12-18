import { type ALL, type OrganizationTag, isTag } from "@/lib/orgs";
import { readStored } from "@/lib/stored";
import { useWindowEvent } from "@/lib/use-event";
import {
  AudioLines,
  Bot,
  ChartPie,
  ClipboardList,
  Cloud,
  Code2,
  Film,
  FolderOpen,
  Globe,
  type Inbox,
  Layers2,
  Mail,
  MessageSquare,
  Plug,
  RefreshCw,
  Sparkles,
  Terminal,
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
export const nav: { id: Page; label: string; icon: typeof Inbox }[] = [
  { id: "home", label: "오늘", icon: Layers2 },
  { id: "bots", label: "봇", icon: Bot },
  { id: "projects", label: "프로젝트", icon: FolderOpen },
  { id: "journal", label: "일지·투두", icon: ClipboardList },
  { id: "tasks", label: "나의 작업", icon: MessageSquare },
  { id: "inbox", label: "알림함", icon: Mail },
  { id: "deployments", label: "배포 상황판", icon: Cloud },
  { id: "routines", label: "루틴", icon: RefreshCw },
  { id: "skills", label: "스킬 관리", icon: Sparkles },
  { id: "usage", label: "사용량", icon: ChartPie },
  { id: "vault", label: "계정·금고", icon: Vault },
  { id: "connectors", label: "커넥터", icon: Plug },
  { id: "browser", label: "브라우저", icon: Globe },
];
export const secondaryPages: Page[] = [
  "journal",
  "deployments",
  "routines",
  "skills",
  "vault",
  "connectors",
];
export const navGroups = [
  { label: "작업 공간", pages: ["home", "projects"] },
  { label: "봇", pages: ["bots"] },
  { label: "알림과 사용량", pages: ["journal", "inbox", "usage"] },
  { label: "작업 도구", pages: ["deployments", "routines", "skills"] },
  { label: "계정과 연결", pages: ["vault", "connectors"] },
];
export const integrations = [
  {
    name: "Claude Code",
    detail: "구독 로그인 · 코드와 대화",
    icon: Sparkles,
    type: "agent",
    status: "사용량 연결",
  },
  {
    name: "Codex",
    detail: "ChatGPT 구독 · 코드와 대화",
    icon: Terminal,
    type: "agent",
    status: "사용량 연결",
  },
  {
    name: "MiniMax",
    detail: "조직별 키 · 금고에서 선택",
    icon: Film,
    type: "media",
    status: "연결 대기",
  },
  {
    name: "Seedance",
    detail: "공식 API · 기존 키 1개",
    icon: Film,
    type: "media",
    status: "연결 대기",
  },
  {
    name: "ComfyUI",
    detail: "워크플로 · 로컬 또는 원격 실행",
    icon: Layers2,
    type: "media",
    status: "연결 대기",
  },
  {
    name: "Mureka",
    detail: "음악 생성 · 이용 방식 확인 필요",
    icon: AudioLines,
    type: "media",
    status: "확인 필요",
  },
  {
    name: "이메일",
    detail: "오늘 온 메일 중 중요한 것만",
    icon: Mail,
    type: "work",
    status: "연결 대기",
  },
  {
    name: "GitHub",
    detail: "저장소 · PR · 리뷰 요청",
    icon: Code2,
    type: "work",
    status: "연결 대기",
  },
  {
    name: "Tailscale",
    detail: "휴대폰에서 나의 맥에 접속",
    icon: Globe,
    type: "work",
    status: "연결 대기",
  },
];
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
  return nav.find((item) => item.id === target)?.id ?? "home";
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
      const next = nav.find((item) => item.id === target);
      if (next) setPage(next.id);
    }
  });
  useEffect(() => {
    const next = page === "home" ? "today" : page;
    if (location.hash.slice(1) !== next) history.replaceState(history.state, "", `#${next}`);
  }, [page]);
}
