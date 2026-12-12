import { attempt } from "@/lib/attempt";
import { errorText } from "@/lib/error-text";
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
import { CheckCheck, ClipboardList, MessagesSquare, Plus, RefreshCw, Users } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { ErrorLine } from "./ui/error-line";
import { Input, Textarea } from "./ui/input";
import { StatusBadge } from "./ui/status-badge";
import "./swarm-board-panel.css";

type BoardView = Pick<Board, "id" | "title" | "repoRoot"> & { tasks: Task[] };
type Peer = { id: string; title: string };
type ProjectScope = { org: string; path: string; thread: string; peers: Peer[] };
const validId = (value: string) => /^[a-zA-Z0-9_-]{1,64}$/.test(value);
const paths = (value: string) =>
  value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
const accessDenied = "Swarm board access denied outside its organization or repository.";

function useOperation() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    void attempt(
      work,
      (reason) => {
        const { text, detail } = errorText(reason);
        if ((detail ?? text) === accessDenied) {
          setError({ text: "현재 조직과 저장소에 속한 보드만 열 수 있어요." });
        } else {
          setError(reason);
        }
      },
      () => setBusy(false),
    );
  }
  return { busy, run, error };
}

function ArtifactPaths({ items }: { items: string[] }) {
  return items.length ? (
    <ul className="swarm-paths">
      {[...new Set(items)].map((path) => (
        <li key={path}>
          <code>{path}</code>
        </li>
      ))}
    </ul>
  ) : null;
}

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
        {done && <StatusBadge tone="success">완료</StatusBadge>}
        {live && <StatusBadge tone="info">점유 중</StatusBadge>}
        {!done && !live && (
          <StatusBadge>{task.status === "claimed" ? "점유 만료" : "대기"}</StatusBadge>
        )}
      </div>
      <small>
        태스크 ID <code>{task.id}</code>
      </small>
      {live && task.leaseUntil && (
        <small>
          @{task.claimedBy} · {new Date(task.leaseUntil * 1000).toLocaleString("ko-KR")}까지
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
          {mine ? "점유 갱신" : "작업 점유"}
        </Button>
      )}
      {mine && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            complete(task.id, summary.trim(), paths(files));
          }}
        >
          <label htmlFor={id}>완료 요약</label>
          <Textarea
            id={id}
            size="sm"
            required
            maxLength={2000}
            value={summary}
            onChange={(event) => setSummary(event.target.value)}
            placeholder="완료한 일과 다음 단계를 적어 주세요."
          />
          <label htmlFor={`${id}-files`}>완료 결과물 경로</label>
          <Textarea
            id={`${id}-files`}
            size="sm"
            value={files}
            onChange={(event) => setFiles(event.target.value)}
            placeholder="선택 사항 · 한 줄에 한 경로"
          />
          <Button type="submit" size="sm" disabled={!summary.trim()}>
            <CheckCheck />
            완료 보고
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
  const [title, setTitle] = useState("");
  const [lease, setLease] = useState("900");
  const [sharedId, setSharedId] = useState("");
  const { busy, run, error } = useOperation();
  const id = useId();
  const leaseSeconds = Number(lease);
  const validLease = Number.isSafeInteger(leaseSeconds) && leaseSeconds > 0;
  function claim(taskId: string) {
    run(async () => {
      if (!validLease) throw new Error("점유 시간은 1초 이상의 정수로 입력해 주세요.");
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
    <section className="swarm-card" aria-label="태스크">
      <div className="swarm-row">
        <h3>
          <ClipboardList />
          태스크
        </h3>
        <StatusBadge>
          {tasks.filter((t) => t.status === "done").length} / {tasks.length} 완료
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
          <label htmlFor={id}>태스크 제목</label>
          <div className="swarm-inline">
            <Input
              id={id}
              size="sm"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={160}
              placeholder="함께 할 작업"
              required
            />
            <Button type="submit" size="sm" disabled={!title.trim()}>
              <Plus />
              태스크 추가
            </Button>
          </div>
        </form>
        <div className="swarm-inline">
          <label htmlFor={`${id}-lease`}>점유 시간(초)</label>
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
          <label htmlFor={`${id}-shared`}>공유 태스크 ID</label>
          <div className="swarm-inline">
            <Input
              id={`${id}-shared`}
              size="sm"
              placeholder="다른 대화에서 받은 ID"
              value={sharedId}
              onChange={(e) => setSharedId(e.target.value)}
            />
            <Button type="submit" variant="outline" size="sm" disabled={!validId(sharedId.trim())}>
              ID로 점유
            </Button>
          </div>
        </form>
        <ErrorLine error={error} failed="태스크를 처리하지 못했어요." />
        <small>이 패널에서 추가하거나 점유한 태스크의 마지막 상태를 표시합니다.</small>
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

function Mentions({
  board,
  initial,
  peers,
}: { board: BoardRef; initial: BoardMessage[]; peers: Peer[] }) {
  const [unread, setUnread] = useState(initial);
  const [checked, setChecked] = useState<string[]>([]);
  const [body, setBody] = useState("");
  const [files, setFiles] = useState("");
  const [sent, setSent] = useState<BoardMessage | null>(null);
  const { run, busy, error } = useOperation();
  const id = useId();
  const handles = Array.from(body.matchAll(/(?:^|\s)@[\w-]+/gu), (match) =>
    match[0].trim().slice(1).toLowerCase(),
  );
  const mentions = [...new Set(handles)];
  async function refresh() {
    const messages = requireP2(await p2.swarmBoardUnreadMentions(board));
    setUnread(messages);
    setChecked([]);
  }
  function acknowledge() {
    run(async () => {
      requireP2(
        await p2.swarmBoardAckMentions({
          ...board,
          mentionHandle: board.thread,
          messageIds: checked,
        }),
      );
      setUnread(unread.filter((message) => !checked.includes(message.id)));
      setChecked([]);
    });
  }
  return (
    <section className="swarm-card" aria-label="멘션">
      <div className="swarm-row">
        <h3>
          <MessagesSquare />
          미확인 멘션 <StatusBadge tone="info">{unread.length}</StatusBadge>
        </h3>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={busy}
          onClick={() => run(refresh)}
        >
          <RefreshCw />
          새로고침
        </Button>
      </div>
      <ErrorLine error={error} failed="멘션을 처리하지 못했어요." />
      <fieldset disabled={busy}>
        {unread.length ? (
          <>
            <ul className="swarm-list">
              {unread.map((message) => (
                <li key={message.id} className="swarm-message">
                  <Checkbox
                    checked={checked.includes(message.id)}
                    onChange={(value) =>
                      setChecked(
                        value ? [...checked, message.id] : checked.filter((v) => v !== message.id),
                      )
                    }
                  >
                    <strong>@{message.author}</strong>
                    <span className="swarm-body">{message.body}</span>
                  </Checkbox>
                  <ArtifactPaths items={message.artifactPaths} />
                </li>
              ))}
            </ul>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={acknowledge}
              disabled={!checked.length}
            >
              <CheckCheck />
              선택한 멘션 확인
            </Button>
          </>
        ) : (
          <p>확인할 멘션이 없어요.</p>
        )}
        <form
          onSubmit={(event) => {
            event.preventDefault();
            run(async () => {
              const message = requireP2(
                await p2.swarmBoardPostMessage({
                  ...board,
                  messageId: crypto.randomUUID(),
                  body: body.trim(),
                  mentions,
                  artifactPaths: paths(files),
                }),
              );
              setSent(message);
              setBody("");
              setFiles("");
              if (message.mentions.includes(board.thread.toLowerCase())) await refresh();
            });
          }}
        >
          <label htmlFor={id}>인계 내용</label>
          {peers.length > 0 && (
            <details className="swarm-peers">
              <summary>멘션할 대화 선택</summary>
              {peers.map((peer) => (
                <Button
                  key={peer.id}
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={
                    mentions.includes(peer.id.toLowerCase()) ||
                    body.trimEnd().length + peer.id.length + 3 > 4000
                  }
                  onClick={(event) => {
                    setBody(`${[body.trimEnd(), `@${peer.id}`].filter(Boolean).join(" ")} `);
                    event.currentTarget.closest("details")?.removeAttribute("open");
                    document.getElementById(id)?.focus();
                  }}
                >
                  <span>{peer.title}</span>
                  <code>@{peer.id}</code>
                </Button>
              ))}
            </details>
          )}
          <Textarea
            id={id}
            size="sm"
            required
            value={body}
            maxLength={4000}
            placeholder="@대화ID 다음 작업을 확인해 주세요."
            onChange={(e) => setBody(e.target.value)}
          />
          <label htmlFor={`${id}-files`}>인계 결과물 경로</label>
          <Textarea
            size="sm"
            id={`${id}-files`}
            value={files}
            onChange={(e) => setFiles(e.target.value)}
            placeholder="선택 사항 · 한 줄에 한 경로"
          />
          <Button type="submit" size="sm" disabled={!mentions.length}>
            메시지 보내기
          </Button>
        </form>
        {sent && (
          <div className="swarm-message" aria-live="polite">
            <small>보낸 메시지</small>
            <p>{sent.body}</p>
            <ArtifactPaths items={sent.artifactPaths} />
          </div>
        )}
      </fieldset>
    </section>
  );
}

function ProjectBoards({ org, path, thread, peers }: ProjectScope) {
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
          ? { ...b, tasks: [task, ...b.tasks.filter((t) => t.id !== task.id)] }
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
            협업 보드
          </h2>
          <StatusBadge tone="info">{org}</StatusBadge>
        </div>
        <code className="swarm-repo">{active?.repoRoot ?? path}</code>
        <small>
          내 대화 <code>@{thread}</code>
        </small>
      </header>
      {active ? (
        <>
          <div className="swarm-row swarm-current">
            <div>
              {active.title !== current && <strong>{active.title}</strong>}
              <small>
                보드 ID <code>{current}</code>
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
              보드 전환
            </Button>
          </div>
          <Tasks board={board} tasks={active.tasks} save={save} />
          <Mentions board={board} initial={initial} peers={peers} />
        </>
      ) : (
        <section className="swarm-card" aria-label="보드 선택">
          <h3>보드 선택</h3>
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
            <label htmlFor={id}>보드 ID</label>
            <div className="swarm-inline">
              <Input
                id={id}
                size="sm"
                value={boardId}
                maxLength={64}
                placeholder="공유받은 ID 입력"
                onChange={(e) => setBoardId(e.target.value)}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!validId(boardId.trim())}
                onClick={() => open(boardId.trim())}
              >
                보드 열기
              </Button>
            </div>
            <small>
              새 보드는 ID를 비워 두면 자동으로 생성해요. 직접 정할 땐 영문, 숫자, 밑줄과 하이픈만
              사용하세요.
            </small>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                create();
              }}
            >
              <label htmlFor={`${id}-title`}>보드 이름</label>
              <Input
                id={`${id}-title`}
                size="sm"
                required
                maxLength={120}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="예시 · 배포 준비"
              />
              <Button
                type="submit"
                size="sm"
                disabled={!title.trim() || (!!boardId.trim() && !validId(boardId.trim()))}
              >
                <Plus />
                보드 만들기
              </Button>
            </form>
            <ErrorLine error={error} failed="협업 보드를 열지 못했어요." />
          </fieldset>
        </section>
      )}
    </div>
  );
}

export function SwarmBoardPanel({ scope }: { scope: string }) {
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
        <h2>협업 보드</h2>
        <p>활성 프로젝트 대화에서 협업 보드를 열어 주세요.</p>
      </div>
    );
  }
  return (
    <ProjectBoards
      key={scope}
      org={org}
      path={project.path}
      thread={thread}
      peers={sessions.filter((s) => s.id !== thread)}
    />
  );
}
