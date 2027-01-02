import { type Page, type Task, navItems } from "@/app/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useText } from "@/features/organizations/language";
import { ArrowRight, Check, Circle, MessageSquare, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { Input } from "../components/ui/input";
import { Item } from "../components/ui/rows";

function SearchResults({
  query,
  tasks,
  onNavigate,
  onTask,
  onClose,
}: {
  query: string;
  tasks: Task[];
  onNavigate: (page: Page) => void;
  onTask: (task: Task) => void;
  onClose: () => void;
}) {
  const t = useText();
  const nav = navItems(t);
  const pages = query ? nav.filter((n) => n.label.includes(query)) : nav;
  const needle = query.toLowerCase();
  const found = query ? tasks.filter((task) => task.text.toLowerCase().includes(needle)) : [];
  return (
    <div className="search-results">
      {pages.map((n) => (
        <Item
          size="sm"
          key={n.id}
          onClick={() => {
            onNavigate(n.id);
            onClose();
          }}
        >
          <n.icon size={17} />
          {n.label}
          <ArrowRight size={14} />
        </Item>
      ))}
      {found.slice(0, 5).map((task) => (
        <Item
          size="sm"
          key={task.id}
          onClick={() => {
            onTask(task);
            onClose();
          }}
        >
          <MessageSquare size={17} />
          <span>{task.text}</span>
          <Badge variant="outline">{task.org}</Badge>
        </Item>
      ))}
      {query && !pages.length && !found.length && (
        <p className="search-empty">
          {t("No matching screens or requests.", "일치하는 화면이나 요청이 없어요.")}
        </p>
      )}
    </div>
  );
}

export function SearchDialog({
  open,
  onOpenChange,
  tasks,
  onNavigate,
  onTask,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tasks: Task[];
  onNavigate: (page: Page) => void;
  onTask: (task: Task) => void;
}) {
  const t = useText();
  const [search, setSearch] = useState("");
  const [debounced, setDebounced] = useState("");
  useEffect(() => {
    if (!search) return;
    const id = setTimeout(() => setDebounced(search), 150);
    return () => clearTimeout(id);
  }, [search]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="search-dialog">
        <DialogHeader>
          <DialogTitle>{t("Quick find", "빠르게 찾기")}</DialogTitle>
          <DialogDescription>
            {t("Search screens or saved requests.", "화면이나 저장된 요청을 검색하세요.")}
          </DialogDescription>
        </DialogHeader>
        <div className="search-input">
          <Search size={18} />
          <Input
            bare
            autoFocus
            value={search}
            onChange={(e) => {
              const next = e.target.value;
              setSearch(next);
              if (!next) setDebounced("");
            }}
            placeholder={t("Search screens, requests…", "화면, 요청 검색…")}
            aria-label={t("Search", "검색어")}
          />
        </div>
        <SearchResults
          query={debounced}
          tasks={tasks}
          onNavigate={onNavigate}
          onTask={onTask}
          onClose={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
}

export function TaskDialog({
  task,
  onClose,
  onRun,
  onToggle,
  onDelete,
}: {
  task: Task | null;
  onClose: () => void;
  onRun: (task: Task) => void;
  onToggle: (task: Task) => void;
  onDelete: (task: Task) => void;
}) {
  const t = useText();
  return (
    <Dialog open={!!task} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t("Saved request", "저장된 요청")}</DialogTitle>
          <DialogDescription>
            {task?.org} · {task?.agent}
          </DialogDescription>
        </DialogHeader>
        <p className="task-detail-text">{task?.text}</p>
        <div className="dialog-note">
          <Circle size={14} />
          {t(
            "This is a saved request. Choose a project to run it.",
            "보관한 요청입니다. 프로젝트를 선택해 실행할 수 있습니다.",
          )}
        </div>
        <Button
          onClick={() => {
            if (task) onRun(task);
          }}
        >
          {t("Run in project", "프로젝트에서 실행")}
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            if (task) onToggle(task);
          }}
        >
          <Check size={15} />
          {task?.state === "done"
            ? t("Mark as to-do again", "다시 할 일로 표시")
            : t("Mark as done", "완료로 표시")}
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            if (task) onDelete(task);
          }}
        >
          {t("Delete request", "요청 삭제")}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
