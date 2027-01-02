import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { useWorkspacePart } from "@/lib/bots";
import type { DevServer } from "@/lib/dev-server-reply";
import { errorMessage } from "@/lib/error-text";
import { poll as ask, call, nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { ChevronDown, ExternalLink, Server, Square, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { ChatLink } from "./chat-link";
import { Button } from "./ui/button";
import "./session-servers.css";
const serverLabels = (t: Text): Record<DevServer["status"], string> => ({
  running: t("Running", "실행 중"),
  failed: t("Failed to run", "실행 실패"),
  stopped: t("Stopped", "종료됨"),
});
function serversLine(t: Text, running: number) {
  if (running === 0) return t("Dev servers stopped", "개발 서버 종료됨");
  if (running === 1) return t("1 dev server running", "개발 서버 1개 실행 중");
  return t("{count} dev servers running", "개발 서버 {count}개 실행 중", { count: running });
}
export function SessionServers({
  sessionId,
  active,
  canExecute,
}: { sessionId: string; active: boolean; canExecute: boolean }) {
  const t = useText();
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
          const rows = await ask("session_servers", {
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
          if (live)
            setError(
              errorMessage(e, {
                en: "Couldn't load the chat's dev servers.",
                ko: "대화의 개발 서버를 불러오지 못했어요.",
              }),
            );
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
        setError(
          errorMessage(
            e,
            t("Couldn't change the chat's dev servers.", "대화의 개발 서버를 바꾸지 못했어요."),
          ),
        );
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
        <span>{serversLine(t, running)}</span>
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
                  {serverLabels(t)[s.status] ?? t("Stopped", "종료됨")}
                </small>
                {s.ports.map((port) =>
                  remoteWorkspace ? (
                    <small key={port}>
                      {t("localhost:{port} on the Mac", "Mac의 localhost:{port}", { port })}
                    </small>
                  ) : (
                    <ChatLink key={port} projectId={projectId} href={`http://localhost:${port}`}>
                      {"localhost:" as const}
                      {port}
                      <ExternalLink size={12} />
                    </ChatLink>
                  ),
                )}
                {!s.ports.length && isRunning && (
                  <small>{t("Preparing port", "포트 준비 중")}</small>
                )}
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={!canExecute || busy !== null}
                title={
                  isRunning
                    ? t("Stop this server", "이 서버 종료")
                    : t("Remove from list", "목록에서 정리")
                }
                aria-label={
                  isRunning
                    ? t("Stop {name}", "{name} 종료", { name: s.label })
                    : t("Remove {name} from list", "{name} 목록에서 정리", { name: s.label })
                }
                onClick={() => void act(s.id, isRunning ? "stop" : "remove")}
              >
                {isRunning ? <Square size={13} /> : <Trash2 size={14} />}
              </Button>
            </div>
          );
        })}
        <ErrorLine>{error}</ErrorLine>
      </div>
    </details>
  );
}
