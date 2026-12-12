import { attempt } from "@/lib/attempt";
import type { BotRow } from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { type Session, call } from "@/lib/workspace";
import { Archive, ArchiveRestore, Clock3, LoaderCircle } from "lucide-react";
import { memo } from "react";
import { AgentMark } from "./agent-mark";
import { BotAvatar, normalizeAvatar } from "./bot-avatar";
import type { WorkSeed } from "./project-workspace";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { MenuButton } from "./ui/rows";

export type NavRow = Pick<
  Session,
  "id" | "projectId" | "title" | "provider" | "kind" | "botId" | "status"
> & {
  archived: boolean;
  queued: boolean;
};
const archiveSession = (id: string, archived: boolean, onError: (text: string) => void) =>
  attempt(
    async () => {
      await call("manage_session", { sessionId: id, archived });
    },
    (e) => {
      onError(errorMessage(e, "프로젝트 작업을 마치지 못했어요."));
    },
  );
function SessionAction({ row: s, onError }: { row: NavRow; onError: (text: string) => void }) {
  switch (s.status) {
    case "queued":
      return <Clock3 size={13} aria-label="실행 대기" />;
    case "running":
      return <LoaderCircle className="session-spinner" size={13} aria-label="실행 중" />;
    case "waiting":
      return <i className="session-waiting" aria-label="확인 필요" />;
    default:
      return (
        <Button
          variant="ghost"
          size="icon-xs"
          className="session-archive"
          aria-label={s.archived ? `${s.title} 보관 해제` : `${s.title} 보관`}
          onClick={() => void archiveSession(s.id, !s.archived, onError)}
        >
          {s.archived ? <ArchiveRestore size={13} /> : <Archive size={13} />}
        </Button>
      );
  }
}
export const NavSessionRow = memo(function NavSessionRow({
  row: s,
  current,
  path,
  bot,
  archivedMode,
  checked,
  eligible,
  deleting,
  onOpen,
  onError,
  onSelect,
}: {
  row: NavRow;
  current: boolean;
  path?: string;
  bot?: BotRow;
  archivedMode: boolean;
  checked: boolean;
  eligible: boolean;
  deleting: boolean;
  onOpen: (seed: WorkSeed) => void;
  onError: (text: string) => void;
  onSelect: (id: string, on: boolean) => void;
}) {
  return (
    <div className={`project-nav-row ${current ? "selected" : ""}`}>
      {archivedMode && (
        <Checkbox
          className="archive-session-checkbox"
          checked={checked}
          disabled={deleting || !eligible}
          onChange={(on) => onSelect(s.id, on)}
        >
          <span className="sr-only">{s.title} 삭제 선택</span>
        </Checkbox>
      )}
      <MenuButton
        className="project-nav-session"
        title={path}
        aria-current={current ? "page" : undefined}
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
        {s.kind === "bot-task" && s.botId && (
          <BotAvatar
            spec={normalizeAvatar(bot?.avatar, s.botId)}
            mood="idle"
            size={16}
            label={`${bot?.name || "봇"} 봇의 작업`}
          />
        )}
      </MenuButton>
      <SessionAction row={s} onError={onError} />
    </div>
  );
});
