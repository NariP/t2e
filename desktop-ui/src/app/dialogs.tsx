import { type Page, type Task, integrations, nav } from "@/app/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
  const pages = query ? nav.filter((n) => n.label.includes(query)) : nav;
  const needle = query.toLowerCase();
  const found = query ? tasks.filter((t) => t.text.toLowerCase().includes(needle)) : [];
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
      {found.slice(0, 5).map((t) => (
        <Item
          size="sm"
          key={t.id}
          onClick={() => {
            onTask(t);
            onClose();
          }}
        >
          <MessageSquare size={17} />
          <span>{t.text}</span>
          <Badge variant="outline">{t.org}</Badge>
        </Item>
      ))}
      {query && !pages.length && !found.length && (
        <p className="search-empty">일치하는 화면이나 요청이 없어요.</p>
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
          <DialogTitle>빠르게 찾기</DialogTitle>
          <DialogDescription>화면이나 저장된 요청을 검색하세요.</DialogDescription>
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
            placeholder="화면, 요청 검색…"
            aria-label="검색어"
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
  return (
    <Dialog open={!!task} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>저장된 요청</DialogTitle>
          <DialogDescription>
            {task?.org} · {task?.agent}
          </DialogDescription>
        </DialogHeader>
        <p className="task-detail-text">{task?.text}</p>
        <div className="dialog-note">
          <Circle size={14} />
          보관한 요청입니다. 프로젝트를 선택해 실행할 수 있습니다.
        </div>
        <Button
          onClick={() => {
            if (task) onRun(task);
          }}
        >
          프로젝트에서 실행
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            if (task) onToggle(task);
          }}
        >
          <Check size={15} />
          {task?.state === "done" ? "다시 할 일로 표시" : "완료로 표시"}
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            if (task) onDelete(task);
          }}
        >
          요청 삭제
        </Button>
      </DialogContent>
    </Dialog>
  );
}

export function IntegrationDialog({
  name,
  onClose,
  onNavigate,
}: { name: string | null; onClose: () => void; onNavigate: (page: Page) => void }) {
  return (
    <Dialog open={!!name} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{name} 연결</DialogTitle>
          <DialogDescription>{integrations.find((i) => i.name === name)?.detail}</DialogDescription>
        </DialogHeader>
        <div className="connection-detail">
          {name === "Claude Code" || name === "Codex" ? (
            <>
              <span className="detail-check">
                <Check size={17} />
                프로젝트 실행 · 메모리 · 사용량
              </span>
              <p>
                프로젝트를 연결하면 기존 구독 로그인으로 작업하고 대화를 이어갈 수 있습니다. 실제
                인증 상태는 프로젝트 화면에서 확인합니다. /status에서 실행기가 제공하는 사용 한도와
                토큰을 확인할 수 있습니다.
              </p>
              <Button
                onClick={() => {
                  onNavigate("usage");
                  onClose();
                }}
              >
                사용량 보기
                <ArrowRight size={15} />
              </Button>
              <Button
                variant="outline"
                onClick={() => {
                  onClose();
                  onNavigate("projects");
                }}
              >
                프로젝트 열기
              </Button>
            </>
          ) : (
            <>
              <Badge variant="secondary">계정별 연결</Badge>
              <p>
                {name === "MiniMax"
                  ? "금고에 저장한 조직별 키를 각각 AI 연결로 등록하세요. 요청마다 선택한 연결의 키를 사용합니다."
                  : name === "Tailscale"
                    ? "연결 및 설정에서 원격 연결을 켜고 Tailscale을 연결한 뒤, 허용할 프로젝트와 기기를 선택하세요."
                    : name === "이메일"
                      ? "메일 계정을 연결하면 오늘 온 메일 중 확인할 요청만 추려 보여줍니다. 알림함에서 계정별 수집원을 설정할 수 있습니다."
                      : name === "ComfyUI"
                        ? "ComfyUI 연결에 API 워크플로 JSON을 제출하고 크리에이티브에서 결과를 확인할 수 있습니다."
                        : name === "Mureka"
                          ? "Mureka 키를 금고에 보관하고 AI 연결을 등록하면 음악 생성과 잔액 조회를 사용할 수 있습니다."
                          : "커넥터에서 제공하는 연결 방식과 계정을 확인하세요. 브라우저 로그인과 API 실행은 별도입니다."}
              </p>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
