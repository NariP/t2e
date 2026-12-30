import { useText } from "@/features/organizations/language";
import { defaultRunner } from "@/lib/default-runner";
import type { Project } from "@/lib/workspace";
import { Plus, Unplug } from "lucide-react";
import type { ReactNode } from "react";
import { OpenProjectFolder } from "./project-folders";
import type { NavRow } from "./project-nav-row";
import type { WorkSeed } from "./project-workspace";
import { Button } from "./ui/button";
import { MenuButton } from "./ui/rows";

const SHORT = 4;

export function ProjectNavItem({
  project: { id, name },
  sessions,
  showAll,
  canFold,
  archived,
  sessionId,
  onOpen,
  onOpenProject,
  onToggle,
  onRemove,
  row,
}: {
  project: Project;
  sessions: NavRow[];
  showAll: boolean;
  canFold: boolean;
  archived: boolean;
  sessionId?: string;
  onOpen: (seed: WorkSeed) => void;
  onOpenProject: (id: string, name: string) => void;
  onToggle: () => void;
  onRemove: () => void;
  row: (session: NavRow) => ReactNode;
}) {
  const t = useText();
  const shown = showAll
    ? sessions
    : sessions.filter((s, index) => index < SHORT || s.id === sessionId);
  const foldLabel = showAll ? t("Collapse", "접기") : t("Show more", "더 보기");
  const foldName = showAll
    ? t("Collapse {name} chats", "{name} 대화 접기", { name })
    : t("Show more {name} chats", "{name} 대화 더 보기", { name });
  return (
    <details open>
      <summary>
        <OpenProjectFolder project={id} name={name} />
        <MenuButton
          className="project-nav-project"
          onClick={(e) => {
            e.preventDefault();
            onOpenProject(id, name);
          }}
        >
          {name}
        </MenuButton>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={t("New chat in {name}", "{name} 새 대화", { name })}
          onClick={(e) => {
            e.preventDefault();
            onOpen({ projectId: id, provider: defaultRunner(), prompt: "", nonce: Date.now() });
          }}
        >
          <Plus />
        </Button>
        <Button
          variant="destructive"
          size="icon-xs"
          aria-label={t("Remove project {name}", "{name} 프로젝트 제거", { name })}
          onClick={(e) => {
            e.preventDefault();
            onRemove();
          }}
        >
          <Unplug />
        </Button>
      </summary>
      {shown.map(row)}
      {sessions.length > SHORT && canFold && (
        <Button
          variant="ghost"
          size="xs"
          className="project-nav-more"
          aria-expanded={showAll}
          aria-label={foldName}
          onClick={onToggle}
        >
          {foldLabel}
        </Button>
      )}
      {!sessions.length && (
        <small>
          {archived
            ? t("No archived chats", "보관한 대화 없음")
            : t("Start a new chat", "새 대화를 시작하세요")}
        </small>
      )}
    </details>
  );
}
