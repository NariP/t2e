import { attempt } from "@/lib/attempt";
import { errorMessage, ignoreOptional } from "@/lib/error-text";
import { providerName } from "@/lib/providers";
import { signals } from "@/lib/signals";
import { themeColor } from "@/lib/theme-color";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ResumeSessionPicker } from "./resume-session-picker";
import { Input } from "./ui/input";
import "@xterm/xterm/css/xterm.css";
import { useSession } from "@/lib/bots";
import {
  useOrgSessionRows,
  useOrgSessions,
  useWorkspaceError,
  useWorkspaceProjects,
} from "@/lib/use-workspace";
import { type Engines, call, nativeWorkspace } from "@/lib/workspace";
import type { WorkSeed } from "./project-workspace";
import { RemoteSessionCard } from "./remote-session-card";
import { Button } from "./ui/button";
import { Select } from "./ui/select";
type Command = "rename" | "resume" | "status" | "compact" | "remote-control";
const names = {
  rename: "이름 변경",
  resume: "대화 이어하기",
  status: "대화 상태",
  compact: "대화 압축",
  "remote-control": "휴대폰에서 이어가기",
};
export function OriginalTerminal({
  id,
  onClose,
  closeOnUnmount = true,
}: { id: string; onClose: () => void; closeOnUnmount?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const closesOnUnmount = useEffectEvent(() => closeOnUnmount);
  useEffect(() => {
    if (!host.current) return;
    const closing = closesOnUnmount();
    const terminal = new Terminal({
      fontSize: 13,
      convertEol: true,
      theme: { background: themeColor("terminal") },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(host.current);
    let live = true;
    let since = 0;
    let timer: ReturnType<typeof setTimeout>;
    let writes = Promise.resolve();
    const resize = () => {
      if (!host.current?.clientWidth) return;
      fit.fit();
      void call("terminal_resize", { id, cols: terminal.cols, rows: terminal.rows }).catch((e) => {
        if (live) setError(errorMessage(e, "대화 정보를 불러오지 못했어요."));
      });
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host.current);
    resize();
    const input = terminal.onData((text) => {
      writes = writes
        .then(() => call<void>("terminal_write", { id, text }))
        .catch((e) => {
          if (live) setError(errorMessage(e, "대화 정보를 불러오지 못했어요."));
        });
    });
    async function poll() {
      const again = await attempt(
        async () => {
          const data = await call<{
            reset: boolean;
            next: number;
            bytes: number[];
            running: boolean;
          }>("terminal_read", { id, since });
          if (!live) return false;
          if (data.reset) terminal.reset();
          if (data.bytes.length) terminal.write(new Uint8Array(data.bytes));
          since = data.next;
          if (!data.running) {
            setError("터미널 실행이 끝났어요.");
            return false;
          }
          return true;
        },
        (e) => {
          if (live) setError(errorMessage(e, "대화 정보를 불러오지 못했어요."));
          return false;
        },
      );
      if (again && live) timer = setTimeout(poll, 250);
    }
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
      observer.disconnect();
      input.dispose();
      terminal.dispose();
      if (closing) ignoreOptional(call("terminal_close", { id }));
    };
  }, [id]);
  return (
    <>
      <div ref={host} style={{ height: 420, minWidth: 0 }} />
      {error && <output>{error}</output>}
      <Button variant="outline" onClick={onClose}>
        터미널 종료
      </Button>
    </>
  );
}
function ResumeCommand({ org, onOpen }: { org: string; onOpen: (seed: WorkSeed) => void }) {
  const all = useWorkspaceProjects("all");
  const sessions = useOrgSessions("all", "both");
  return (
    <section className="tool-pane">
      <h2>대화 이어하기</h2>
      <ResumeSessionPicker
        org={org}
        projects={all.allProjects}
        sessions={sessions}
        onOpen={(s) => {
          if (all.assistantProjects.some((p) => p.id === s.projectId))
            signals.assistantResume.send({ sessionId: s.id, provider: s.provider });
          else
            onOpen({
              projectId: s.projectId,
              sessionId: s.id,
              provider: s.provider,
              prompt: "",
              nonce: Date.now(),
            });
        }}
      />
    </section>
  );
}
export function SessionCommandPanel({
  scope,
  command,
  onOpen,
}: { scope: string; command: Command; onOpen: (seed: WorkSeed) => void }) {
  return command === "resume" ? (
    <ResumeCommand org={scope.split(":")[0] ?? ""} onOpen={onOpen} />
  ) : (
    <SessionCommand scope={scope} command={command} onOpen={onOpen} />
  );
}
function SessionCommand({
  scope,
  command,
  onOpen,
}: { scope: string; command: Exclude<Command, "resume">; onOpen: (seed: WorkSeed) => void }) {
  const [org = "", location = "", projectId, currentId] = scope.split(":");
  const projects = useWorkspaceProjects(org).projects;
  const syncError = useWorkspaceError();
  const rows = useOrgSessionRows(
    org,
    (s) =>
      !s.archived && (!["project", "assistant"].includes(location) || s.projectId === projectId)
        ? { id: s.id, title: s.title, projectId: s.projectId }
        : undefined,
    location === "assistant" ? "assistant" : "projects",
  );
  const [id, setId] = useState(["project", "assistant"].includes(location) ? currentId : "");
  const [title, setTitle] = useState("");
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [engines, setEngines] = useState<Engines | null>(null);
  const shownId = command === "remote-control" ? currentId : id;
  const shown = useSession(rows.some((s) => s.id === shownId) ? shownId : undefined);
  const session = command === "remote-control" ? undefined : shown;
  const running = session && ["running", "waiting"].includes(session.status);
  const titleKey = `${session?.id ?? ""}\n${session?.title ?? ""}`;
  const [titleOf, setTitleOf] = useState<string | null>(null);
  if (titleOf !== titleKey) {
    setTitleOf(titleKey);
    setTitle(session?.title || "");
  }
  useEffect(() => {
    let live = true;
    if (command === "status" && nativeWorkspace)
      void call<Engines>("engines_status")
        .then((v) => {
          if (live) setEngines(v);
        })
        .catch((e) => {
          if (live) setError(errorMessage(e, "대화 정보를 불러오지 못했어요."));
        });
    return () => {
      live = false;
    };
  }, [command]);
  async function action() {
    if (!session) return;
    setBusy(true);
    setError("");
    setMessage("");
    await attempt(
      async () => {
        if (command === "rename") {
          await call("manage_session", {
            sessionId: session.id,
            title: title.trim(),
            archived: null,
          });
          setMessage("이름을 변경했어요.");
        } else if (command === "compact") {
          await call("start_work", {
            clientMessageId: crypto.randomUUID(),
            permissionMode: session.permissionMode,
            projectId: session.projectId,
            sessionId: session.id,
            provider: session.provider,
            prompt: "/compact",
            model: session.model,
            effort: session.effort,
            attachments: [],
          });
          setMessage("압축을 요청했어요. 대화에서 진행 상태를 확인하세요.");
        }
      },
      (e) => {
        setError(errorMessage(e, "명령을 실행하지 못했어요."));
      },
      () => {
        setBusy(false);
      },
    );
  }
  if (command === "remote-control")
    return (
      <div className="tool-pane">
        <RemoteSessionCard session={shown} />
      </div>
    );
  return (
    <section className="tool-pane">
      <h2>{names[command]}</h2>
      {
        <Select
          label="대화"
          value={id || ""}
          onValueChange={setId}
          options={rows.map((s) => ({
            value: s.id,
            label: `${s.title} · ${projects.find((p) => p.id === s.projectId)?.name || ""}`,
          }))}
        />
      }
      {!nativeWorkspace && (
        <output>실제 대화 명령은 T2E Mac 앱이나 연결된 원격 화면에서 사용할 수 있어요.</output>
      )}
      {nativeWorkspace && !rows.length && (
        <p>아직 선택할 대화가 없어요. 프로젝트에서 대화를 시작한 뒤 사용해 주세요.</p>
      )}
      {session && command !== "rename" && command !== "status" && !session.runId && (
        <p>실행기에서 한 번 이상 진행한 대화가 필요해요.</p>
      )}
      {running && command === "compact" && <p>진행 중인 작업이 끝나면 실행할 수 있어요.</p>}
      {syncError && <p role="alert">{syncError}</p>}
      {error && <p role="alert">{error}</p>}
      {message && <output>{message}</output>}
      {command === "rename" && (
        <>
          <Input
            aria-label="새 대화 이름"
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
          />
          <Button disabled={!session || busy || !title.trim()} onClick={() => void action()}>
            저장
          </Button>
        </>
      )}
      {command === "status" && (
        <>
          {session && (
            <dl>
              <dt>실행기</dt>
              <dd>{providerName(session.provider, true)}</dd>
              <dt>모델</dt>
              <dd>{session.model || "실행기 기본값"}</dd>
              <dt>에포트</dt>
              <dd>{session.effort || "실행기 기본값"}</dd>
              <dt>진행 상태</dt>
              <dd>{session.status}</dd>
              <dt>최근 작업</dt>
              <dd>{session.activities.at(-1)?.text || "작업 기록 없음"}</dd>
            </dl>
          )}
          {engines && (
            <p>
              Claude {engines.claude.subscription ? "구독 로그인 확인" : "로그인 확인 필요"} · Codex{" "}
              {engines.codex.subscription ? "구독 로그인 확인" : "로그인 확인 필요"}
            </p>
          )}
        </>
      )}
      {command === "compact" && (
        <>
          <p>
            선택한 대화의 실행기에 컨텍스트 압축을 요청합니다. 대화가 짧으면 압축되지 않을 수
            있어요.
          </p>
          <Button disabled={!session?.runId || !!running || busy} onClick={() => void action()}>
            대화 압축
          </Button>
        </>
      )}
      {session && (
        <Button
          variant="outline"
          onClick={() =>
            location === "assistant"
              ? signals.assistantResume.send({
                  org,
                  sessionId: session.id,
                  provider: session.provider,
                })
              : onOpen({
                  projectId: session.projectId,
                  sessionId: session.id,
                  provider: session.provider,
                  prompt: "",
                  nonce: Date.now(),
                })
          }
        >
          대화 열기
        </Button>
      )}
    </section>
  );
}
