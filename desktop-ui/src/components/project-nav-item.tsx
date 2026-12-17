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
  const shown = showAll
    ? sessions
    : sessions.filter((s, index) => index < SHORT || s.id === sessionId);
  const foldLabel = showAll ? "접기" : "더 보기";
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
          aria-label={`${name} 새 대화`}
          onClick={(e) => {
            e.preventDefault();
            onOpen({ projectId: id, provider: "claude", prompt: "", nonce: Date.now() });
          }}
        >
          <Plus />
        </Button>
        <Button
          variant="destructive"
          size="icon-xs"
          aria-label={`${name} 프로젝트 제거`}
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
          aria-label={`${name} 대화 ${foldLabel}`}
          onClick={onToggle}
        >
          {foldLabel}
        </Button>
      )}
      {!sessions.length && <small>{archived ? "보관한 대화 없음" : "새 대화를 시작하세요"}</small>}
    </details>
  );
}
