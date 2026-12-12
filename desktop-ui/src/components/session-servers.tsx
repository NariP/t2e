import { attempt } from "@/lib/attempt";
import { useWorkspacePart } from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { poll as ask, call, nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { ChevronDown, ExternalLink, Server, Square, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { ChatLink } from "./chat-link";
import { Button } from "./ui/button";
import "./session-servers.css";
type DevServer = {
  id: string;
  label: string;
  cwd: string;
  pid: number;
  status: "running" | "stopped" | "failed";
  ports: number[];
  startedAt: string;
};
const serverLabels: Record<DevServer["status"], string> = {
  running: "실행 중",
  failed: "실행 실패",
  stopped: "종료됨",
};
export function SessionServers({
  sessionId,
  active,
  canExecute,
}: { sessionId: string; active: boolean; canExecute: boolean }) {
  const projectId = useWorkspacePart((d) => d.sessions.find((s) => s.id === sessionId)?.projectId);
  const [servers, setServers] = useState<DevServer[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const watched = `${sessionId}\n${active}`;
  const [watchedFor, setWatchedFor] = useState(watched);
  if (watchedFor !== watched) {
    setWatchedFor(watched);
    setServers([]);
    setError("");
  }
  useEffect(() => {
    if (!active || !nativeWorkspace) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      await attempt(
        async () => {
          const rows = await ask<DevServer[]>("session_servers", {
            sessionId,
            action: "list",
            id: null,
          });
          if (live) {
            setServers(rows);
            setError("");
          }
        },
        (e) => {
          if (live) setError(errorMessage(e, "대화의 개발 서버를 불러오지 못했어요."));
        },
        () => {
          if (live) timer = setTimeout(poll, 6000);
        },
      );
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [sessionId, active]);
  async function act(id: string, action: "stop" | "remove") {
    setBusy(id);
    setError("");
    await attempt(
      async () => {
        await call("session_servers", { sessionId, action, id });
        setServers(await call("session_servers", { sessionId, action: "list", id: null }));
      },
      (e) => {
        setError(errorMessage(e, "대화의 개발 서버를 바꾸지 못했어요."));
      },
      () => {
        setBusy(null);
      },
    );
  }
  if (!servers.length && !error) return null;
  const running = servers.filter((s) => s.status === "running").length;
  return (
    <details className="session-servers" open>
      <summary>
        <Server size={15} />
        <span>개발 서버 {running ? `${running}개 실행 중` : "종료됨"}</span>
        <ChevronDown size={14} />
      </summary>
      <div className="session-server-list">
        {servers.map((s) => {
          const isRunning = s.status === "running";
          return (
            <div className="session-server" key={s.id}>
              <div className="session-server-info">
                <strong>{s.label}</strong>
                <small>
                  {s.cwd.split("/").filter(Boolean).slice(-2).join("/")} ·{" "}
                  {serverLabels[s.status] ?? "종료됨"}
                </small>
                {s.ports.map((port) =>
                  remoteWorkspace ? (
                    <small key={port}>Mac의 localhost:{port}</small>
                  ) : (
                    <ChatLink key={port} projectId={projectId} href={`http://localhost:${port}`}>
                      localhost:{port}
                      <ExternalLink size={12} />
                    </ChatLink>
                  ),
                )}
                {!s.ports.length && isRunning && <small>포트 준비 중</small>}
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={!canExecute || busy !== null}
                title={isRunning ? "이 서버 종료" : "목록에서 정리"}
                aria-label={isRunning ? `${s.label} 종료` : `${s.label} 목록에서 정리`}
                onClick={() => void act(s.id, isRunning ? "stop" : "remove")}
              >
                {isRunning ? <Square size={13} /> : <Trash2 size={14} />}
              </Button>
            </div>
          );
        })}
        {error && (
          <span role="alert" data-inline="small">
            {error}
          </span>
        )}
      </div>
    </details>
  );
}
