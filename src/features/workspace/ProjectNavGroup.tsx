import { useEffect, useState } from "react";
import { AgentMark } from "../../components/shell/AgentMark";
import { Icon } from "../../components/shell/SidebarIcon";
import { Button } from "../../components/ui/button";
import { BotAvatar } from "../bots/BotAvatar";
import type { Bot } from "./api";
import { type Conversation, type Project, query } from "./api";
import { transferType } from "./panes";

type Props = {
  project: Project;
  bots: Bot[];
  defaultRunner: "claude" | "codex" | "gemini";
  selected: string;
  search: string;
  archived: boolean;
  revision: number;
  ko: boolean;
  onProject: () => void;
  onNew: () => void;
  onRemove: () => void;
  onThread: (id: string) => void;
  onArchive: (id: string) => void;
};
export function ProjectNavGroup({
  project,
  bots,
  defaultRunner,
  selected,
  search,
  archived,
  revision,
  ko,
  onProject,
  onNew,
  onRemove,
  onThread,
  onArchive,
}: Props) {
  const [data, setData] = useState<{ key: string; rows: Conversation[] } | null>(null);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const key = JSON.stringify([project.id, archived, revision]);
  useEffect(() => {
    let live = true;
    void query<Conversation[]>({ kind: "threads", space: project.id, archived, search: "" }).then(
      (rows) => {
        if (live) {
          setData({ key, rows });
          setError("");
        }
      },
      (err) => {
        if (live) setError(String(err));
      },
    );
    return () => {
      live = false;
    };
  }, [key, project.id, archived]);
  const term = search.trim().toLocaleLowerCase();
  const matchesName = project.name.toLocaleLowerCase().includes(term);
  const rows = (data?.key === key ? data.rows : []).filter(
    (row) => matchesName || row.title.toLocaleLowerCase().includes(term),
  );
  if (term && !matchesName && !rows.length && !error) return null;
  const add = ko ? `${project.name} 새 대화` : `New conversation in ${project.name}`;
  const remove = ko ? `${project.name} 프로젝트 제거` : `Remove ${project.name}`;
  return (
    <details open>
      <summary>
        <Icon name="ChevronDown" size={12} className="project-chevron" />
        <Icon name="Folder" size={14} />
        <Button
          variant="ghost"
          className="project-nav-project"
          onClick={(e) => {
            e.preventDefault();
            onProject();
          }}
        >
          {project.name}
        </Button>
        <Button
          variant="ghost"
          aria-label={add}
          title={add}
          onClick={(e) => {
            e.preventDefault();
            onNew();
          }}
        >
          <Icon name="Plus" size={14} />
        </Button>
        <Button
          variant="ghost"
          aria-label={remove}
          title={remove}
          onClick={(e) => {
            e.preventDefault();
            onRemove();
          }}
        >
          <Icon name="Unplug" size={14} />
        </Button>
      </summary>
      {(expanded || term ? rows : rows.filter((row, i) => i < 4 || row.id === selected)).map(
        (row) => (
          <div key={row.id} className={`project-nav-row ${row.id === selected ? "selected" : ""}`}>
            <Button
              variant="ghost"
              className="project-nav-session"
              title={project.path}
              aria-current={row.id === selected ? "page" : undefined}
              draggable
              onDragStart={(e) => e.dataTransfer.setData(transferType, row.id)}
              onClick={() => onThread(row.id)}
            >
              <AgentMark provider={row.provider ?? defaultRunner} />
              <span>{row.title}</span>
              {row.botId && bots.some((b) => b.id === row.botId) && (
                <BotAvatar
                  id={row.botId}
                  size={16}
                  mood="idle"
                  motion={bots.find((b) => b.id === row.botId)?.motion !== false}
                />
              )}
            </Button>
            <Button
              variant="ghost"
              className="session-archive"
              aria-label={
                archived
                  ? ko
                    ? `${row.title} 보관 해제`
                    : `Restore ${row.title}`
                  : ko
                    ? `${row.title} 보관`
                    : `Archive ${row.title}`
              }
              onClick={() => onArchive(row.id)}
            >
              <Icon name={archived ? "ArchiveRestore" : "Archive"} size={13} />
            </Button>
          </div>
        ),
      )}
      {rows.length > 4 && !term && (
        <Button
          variant="ghost"
          className="project-nav-more"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? (ko ? "접기" : "Show less") : ko ? "더 보기" : "Show more"}
        </Button>
      )}
      {data?.key === key && !rows.length && (
        <small>
          {archived
            ? ko
              ? "보관한 대화 없음"
              : "No archived conversations"
            : ko
              ? "새 대화를 시작하세요"
              : "Start a new conversation"}
        </small>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
