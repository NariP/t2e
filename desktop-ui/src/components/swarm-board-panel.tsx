import { useText } from "@/features/organizations/language";
import { formatDateTime } from "@/lib/format";
import { useKept } from "@/lib/kept-state";
import {
  type Board,
  type BoardMessage,
  type BoardRef,
  type Task,
  p2,
  requireP2,
} from "@/lib/p2-commands";
import { useNow } from "@/lib/use-now";
import { useOrgSessionRows, useWorkspaceProjects } from "@/lib/use-workspace";
import { CheckCheck, ClipboardList, Plus, Users } from "lucide-react";
import { useId, useState } from "react";
import {
  ArtifactPaths,
  Mentions,
  type Peer,
  accessDenied,
  paths,
  useOperation,
} from "./swarm-board-mentions";
import { SwarmBoardTeam } from "./swarm-board-team";
import { Button } from "./ui/button";
import { ErrorLine } from "./ui/error-line";
import { Input, Textarea } from "./ui/input";
import { StatusBadge } from "./ui/status-badge";
import "./swarm-board-panel.css";

type BoardView = Pick<Board, "id" | "title" | "repoRoot"> & { tasks: Task[] };
type ProjectScope = { org: string; path: string; thread: string; peers: Peer[] };
const validId = (value: string) => /^[a-zA-Z0-9_-]{1,64}$/.test(value);
function TaskRow({
  task,
  thread,
  claim,
  complete,
}: {
  task: Task;
  thread: string;
  claim: (id: string) => void;
  complete: (id: string, summary: string, artifacts: string[]) => void;
}) {
  const t = useText();
  const [summary, setSummary] = useState("");
  const [files, setFiles] = useState("");
  const id = useId();
  const now = useNow(1000, task.status === "claimed");
  const live =
    task.status === "claimed" && task.leaseUntil !== null && task.leaseUntil * 1000 > now;
  const mine = live && task.claimedBy === thread;
  const done = task.status === "done";
  return (
    <li className="swarm-task">
      <div className="swarm-row">
        <strong>{task.title}</strong>
        {done && <StatusBadge tone="success">{t("Done", "완료")}</StatusBadge>}
        {live && <StatusBadge tone="info">{t("Claimed", "점유 중")}</StatusBadge>}
        {!done && !live && (
          <StatusBadge>
            {task.status === "claimed" ? t("Claim expired", "점유 만료") : t("Waiting", "대기")}
          </StatusBadge>
        )}
      </div>
      <small>
        {t("Task ID", "태스크 ID")} <code>{task.id}</code>
      </small>
      {live && task.leaseUntil && (
        <small>
          {t("@{handle} · Until {time}", "@{handle} · {time}까지", {
            handle: task.claimedBy ?? "",
            time: formatDateTime(task.leaseUntil * 1000),
          })}
        </small>
      )}
      {done && (
        <>
          <p>{task.summary}</p>
          <ArtifactPaths items={task.artifacts} />
        </>
      )}
      {!done && (!live || mine) && (
        <Button type="button" size="sm" variant="outline" onClick={() => claim(task.id)}>
          {mine ? t("Renew claim", "점유 갱신") : t("Claim task", "작업 점유")}
        </Button>
      )}
      {mine && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            complete(task.id, summary.trim(), paths(files));
          }}
        >
          <label htmlFor={id}>{t("Completion summary", "완료 요약")}</label>
          <Textarea
            id={id}
            size="sm"
            required
            maxLength={2000}
            value={summary}
            onChange={(event) => setSummary(event.target.value)}
            placeholder={t(
              "Write what you finished and the next steps.",
              "완료한 일과 다음 단계를 적어 주세요.",
            )}
          />
          <label htmlFor={`${id}-files`}>{t("Output paths", "완료 결과물 경로")}</label>
          <Textarea
            id={`${id}-files`}
            size="sm"
            value={files}
            onChange={(event) => setFiles(event.target.value)}
            placeholder={t("Optional · One path per line", "선택 사항 · 한 줄에 한 경로")}
          />
          <Button type="submit" size="sm" disabled={!summary.trim()}>
            <CheckCheck />
            {t("Report done", "완료 보고")}
          </Button>
        </form>
      )}
    </li>
  );
}

function Tasks({
  board,
  tasks,
  save,
}: { board: BoardRef; tasks: Task[]; save: (task: Task) => void }) {
  const t = useText();
  const [title, setTitle] = useState("");
  const [lease, setLease] = useState("900");
  const [sharedId, setSharedId] = useState("");
  const { busy, run, error } = useOperation();
  const id = useId();
  const leaseSeconds = Number(lease);
  const validLease = Number.isSafeInteger(leaseSeconds) && leaseSeconds > 0;
  function claim(taskId: string) {
    run(async () => {
      if (!validLease)
        throw new Error(
          t(
            "Enter the claim time as a whole number of 1 second or more.",
            "점유 시간은 1초 이상의 정수로 입력해 주세요.",
          ),
        );
      save(requireP2(await p2.swarmBoardClaimTask({ ...board, taskId, leaseSeconds })));
      setSharedId("");
    });
  }
  function complete(taskId: string, summary: string, artifacts: string[]) {
    run(async () =>
      save(requireP2(await p2.swarmBoardCompleteTask({ ...board, taskId, summary, artifacts }))),
    );
  }
  return (
    <section className="swarm-card" aria-label={t("Tasks", "태스크")}>
      <div className="swarm-row">
        <h3>
          <ClipboardList />
          {t("Tasks", "태스크")}
        </h3>
        <StatusBadge>
          {t("{done} / {total} done", "{done} / {total} 완료", {
            done: tasks.filter((task) => task.status === "done").length,
            total: tasks.length,
          })}
        </StatusBadge>
      </div>
      <fieldset disabled={busy}>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            run(async () => {
              save(
                requireP2(
                  await p2.swarmBoardCreateTask({
                    ...board,
                    taskId: crypto.randomUUID(),
                    title: title.trim(),
                  }),
                ),
              );
              setTitle("");
            });
          }}
        >
          <label htmlFor={id}>{t("Task title", "태스크 제목")}</label>
          <div className="swarm-inline">
            <Input
              id={id}
              size="sm"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={160}
              placeholder={t("Work to do together", "함께 할 작업")}
              required
            />
            <Button type="submit" size="sm" disabled={!title.trim()}>
              <Plus />
              {t("Add task", "태스크 추가")}
            </Button>
          </div>
        </form>
        <div className="swarm-inline">
          <label htmlFor={`${id}-lease`}>{t("Claim time (seconds)", "점유 시간(초)")}</label>
          <Input
            id={`${id}-lease`}
            size="sm"
            type="number"
            min={1}
            step={1}
            value={lease}
            onChange={(e) => setLease(e.target.value)}
            aria-invalid={!validLease}
          />
        </div>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            claim(sharedId.trim());
          }}
        >
          <label htmlFor={`${id}-shared`}>{t("Shared task ID", "공유 태스크 ID")}</label>
          <div className="swarm-inline">
            <Input
              id={`${id}-shared`}
              size="sm"
              placeholder={t("ID received from another chat", "다른 대화에서 받은 ID")}
              value={sharedId}
              onChange={(e) => setSharedId(e.target.value)}
            />
            <Button type="submit" variant="outline" size="sm" disabled={!validId(sharedId.trim())}>
              {t("Claim by ID", "ID로 점유")}
            </Button>
          </div>
        </form>
        <ErrorLine
          error={error}
          failed={{ en: "Could not handle the task.", ko: "태스크를 처리하지 못했어요." }}
        />
        <small>
          {t(
            "Shows the latest state of tasks added or claimed in this panel.",
            "이 패널에서 추가하거나 점유한 태스크의 마지막 상태를 표시합니다.",
          )}
        </small>
        <ul className="swarm-list">
          {tasks.map((task) => (
            <TaskRow
              key={task.id}
              task={task}
              thread={board.thread}
              claim={claim}
              complete={complete}
            />
          ))}
        </ul>
      </fieldset>
    </section>
  );
}

function ProjectBoards({ org, path, thread, peers }: ProjectScope) {
  const t = useText();
  const [boards, setBoards] = useKept<BoardView[]>(`boards:${path}`, []);
  const [current, setCurrent] = useState("");
  const [initial, setInitial] = useState<BoardMessage[]>([]);
  const [boardId, setBoardId] = useState("");
  const [title, setTitle] = useState("");
  const { run, error, busy } = useOperation();
  const id = useId();
  const active = boards.find((b) => b.id === current);
  function open(selected: string) {
    run(async () => {
      const messages = requireP2(await p2.swarmBoardUnreadMentions({ thread, boardId: selected }));
      const known = boards.find((b) => b.id === selected);
      if (!known)
        setBoards((list) => [
          ...list,
          { id: selected, title: selected, repoRoot: path, tasks: [] },
        ]);
      setInitial(messages);
      setCurrent(selected);
    });
  }
  function create() {
    run(async () => {
      const board = requireP2(
        await p2.swarmBoardCreate({
          thread,
          boardId: boardId.trim() || crypto.randomUUID(),
          title: title.trim(),
        }),
      );
      if (board.orgId !== org) throw new Error(accessDenied);
      setBoards((list) => [...list, { ...board, tasks: [] }]);
      setInitial([]);
      setTitle("");
      setCurrent(board.id);
    });
  }
  function save(task: Task) {
    setBoards((list) =>
      list.map((b) =>
        b.id === task.boardId
          ? { ...b, tasks: [task, ...b.tasks.filter((other) => other.id !== task.id)] }
          : b,
      ),
    );
  }
  const board = { thread, boardId: current };
  return (
    <div className="tool-pane swarm-panel">
      <header>
        <div className="swarm-row">
          <h2>
            <Users />
            {t("Collaboration board", "협업 보드")}
          </h2>
          <StatusBadge tone="info">{org}</StatusBadge>
        </div>
        <code className="swarm-repo">{active?.repoRoot ?? path}</code>
        <small>
          {t("My chat", "내 대화")} <code>@{thread}</code>
        </small>
      </header>
      {active ? (
        <>
          <div className="swarm-row swarm-current">
            <div>
              {active.title !== current && <strong>{active.title}</strong>}
              <small>
                {t("Board ID", "보드 ID")} <code>{current}</code>
              </small>
            </div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => {
                setCurrent("");
                setBoardId("");
              }}
            >
              {t("Switch board", "보드 전환")}
            </Button>
          </div>
          <SwarmBoardTeam thread={thread} boardId={current} />
          <Tasks board={board} tasks={active.tasks} save={save} />
          <Mentions board={board} initial={initial} peers={peers} />
        </>
      ) : (
        <section className="swarm-card" aria-label={t("Choose a board", "보드 선택")}>
          <h3>{t("Choose a board", "보드 선택")}</h3>
          <fieldset disabled={busy}>
            {boards.map((b) => (
              <Button
                key={b.id}
                type="button"
                variant="outline"
                size="sm"
                onClick={() => open(b.id)}
              >
                {b.title}
              </Button>
            ))}
            <label htmlFor={id}>{t("Board ID", "보드 ID")}</label>
            <div className="swarm-inline">
              <Input
                id={id}
                size="sm"
                value={boardId}
                maxLength={64}
                placeholder={t("Enter a shared ID", "공유받은 ID 입력")}
                onChange={(e) => setBoardId(e.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!validId(boardId.trim())}
                onClick={() => open(boardId.trim())}
              >
                {t("Open board", "보드 열기")}
              </Button>
            </div>
            <small>
              {t(
                "Leave the ID empty to create a new board automatically. To set one yourself, use only letters, numbers, underscores and hyphens.",
                "새 보드는 ID를 비워 두면 자동으로 생성해요. 직접 정할 땐 영문, 숫자, 밑줄과 하이픈만 사용하세요.",
              )}
            </small>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                create();
              }}
            >
              <label htmlFor={`${id}-title`}>{t("Board name", "보드 이름")}</label>
              <Input
                id={`${id}-title`}
                size="sm"
                required
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t("Example · Release prep", "예시 · 배포 준비")}
              />
              <Button
                type="submit"
                size="sm"
                disabled={!title.trim() || (!!boardId.trim() && !validId(boardId.trim()))}
              >
                <Plus />
                {t("Create board", "보드 만들기")}
              </Button>
            </form>
            <ErrorLine
              error={error}
              failed={{
                en: "Could not open the collaboration board.",
                ko: "협업 보드를 열지 못했어요.",
              }}
            />
          </fieldset>
        </section>
      )}
    </div>
  );
}

export function SwarmBoardPanel({ scope }: { scope: string }) {
  const t = useText();
  const [org = "", kind, projectId, thread = ""] = scope.split(":");
  const { projects } = useWorkspaceProjects(org);
  const project = projects.find((item) => item.id === projectId && item.org === org);
  const sessions = useOrgSessionRows(org, (s) =>
    s.projectId === projectId && !s.archived && !s.reviewOnly && validId(s.id)
      ? { id: s.id, title: s.title }
      : undefined,
  );
  if (
    kind !== "project" ||
    !project ||
    !sessions.some((s) => s.id === thread) ||
    thread.startsWith("new-")
  ) {
    return (
      <div className="tool-pane swarm-panel">
        <h2>{t("Collaboration board", "협업 보드")}</h2>
        <p>
          {t(
            "Open the collaboration board from an active project chat.",
            "활성 프로젝트 대화에서 협업 보드를 열어 주세요.",
          )}
        </p>
      </div>
    );
  }
  return (
    <ProjectBoards
      key={scope}
      org={org}
      path={project.path ?? ""}
      thread={thread}
      peers={sessions.filter((s) => s.id !== thread)}
    />
  );
}
