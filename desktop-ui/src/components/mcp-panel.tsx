import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage, ignoreOptional } from "@/lib/error-text";
import { useHide } from "@/lib/hide-mode";
import { useHostEvent } from "@/lib/host-events";
import { displayProfileMeta, useRunnerProfiles } from "@/lib/runner-profiles";
import { signals } from "@/lib/signals";
import { useWorkspaceProjects } from "@/lib/use-workspace";
import { call, nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { RefreshCw } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { OriginalTerminal } from "./session-command-panel";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Select } from "./ui/select";
import "./mcp-panel.css";
type Server = { name: string; status: string; canAuthenticate: boolean; tools: { name: string }[] };
const statusLabels = (t: Text): Record<string, string> => ({
  connected: t("Connected", "연결됨"),
  failed: t("Connection failed", "연결 실패"),
  "needs-auth": t("Sign-in needed", "로그인 필요"),
  pending: t("Connecting", "연결 중"),
  disabled: t("Off", "사용 안 함"),
});
function toolCount(t: Text, server: Server) {
  if (server.status !== "connected" || !server.tools.length) return "";
  return server.tools.length === 1
    ? t(" · 1 tool", " · 도구 {count}개", { count: 1 })
    : t(" · {count} tools", " · 도구 {count}개", { count: server.tools.length });
}
export function McpPanel({ scope, active }: { scope: string; active: boolean }) {
  const t = useText();
  const [org = "", location = "", scopedProject = ""] = scope.split(":");
  const data = useWorkspaceProjects(org);
  const [selected, setSelected] = useState(
    ["project", "assistant"].includes(location) ? scopedProject : "",
  );
  const [servers, setServers] = useState<Server[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [terminal, setTerminal] = useState("");
  const [authName, setAuthName] = useState("");
  const revision = useRef(0);
  const alive = useRef(true);
  const terminalRef = useRef("");
  const pid = selected || data.assistantProjects[0]?.id || data.projects[0]?.id;
  const local = nativeWorkspace && !remoteWorkspace;
  const hide = useHide();
  const { status: profilesStatus } = useRunnerProfiles();
  const claudeProfiles = profilesStatus?.providers?.claude;
  const activeClaudeProfile =
    claudeProfiles?.profiles?.find(
      (item) => item.id === claudeProfiles.activeProfileId || item.isActive,
    ) ?? null;
  const activeClaudeDisplay = activeClaudeProfile
    ? displayProfileMeta(activeClaudeProfile, hide, t)
    : null;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (terminalRef.current) ignoreOptional(call("terminal_close", { id: terminalRef.current }));
    };
  }, []);
  async function fetchServers() {
    const seq = ++revision.current;
    await attempt(
      async () => {
        const result = await call("engine_capabilities", {
          provider: "claude",
          projectId: pid,
          serverStatus: true,
        });
        if (alive.current && seq === revision.current) setServers(result.servers);
      },
      (e) => {
        if (alive.current && seq === revision.current)
          setError(
            errorMessage(
              e,
              t("Couldn't load the MCP server list.", "MCP 서버 목록을 불러오지 못했어요."),
            ),
          );
      },
      () => {
        if (alive.current && seq === revision.current) setBusy(false);
      },
    );
  }
  async function refresh() {
    if (!pid || !local) return;
    setBusy(true);
    setError("");
    await fetchServers();
  }
  const [shown, setShown] = useState<{ pid?: string; active: boolean } | null>(null);
  if (!shown || shown.pid !== pid || shown.active !== active) {
    setShown({ pid, active });
    setServers([]);
    if (active && !terminal && pid && local) {
      setBusy(true);
      setError("");
    }
  }
  const onShow = useEffectEvent((projectId: string | undefined, isActive: boolean) => {
    revision.current++;
    if (isActive && !terminal && projectId && local) void fetchServers();
  });
  useEffect(() => {
    onShow(pid, active);
  }, [pid, active]);
  const onProfileChange = useEffectEvent(() => {
    revision.current++;
    if (active && !terminal && pid && local) void fetchServers();
  });
  signals.runnerProfilesChange.useOn(onProfileChange);
  useHostEvent("t2e:runner-profiles-changed", onProfileChange);
  async function login(server: Server) {
    if (!pid) return;
    setBusy(true);
    setError("");
    return await attempt(
      async () => {
        const id = await call("mcp_login", { projectId: pid, server: server.name });
        if (!alive.current) {
          void call("terminal_close", { id });
          return;
        }
        terminalRef.current = id;
        setTerminal(id);
        setAuthName(server.name);
      },
      (e) => {
        if (alive.current)
          setError(
            errorMessage(
              e,
              t("Couldn't load the MCP server list.", "MCP 서버 목록을 불러오지 못했어요."),
            ),
          );
      },
      () => {
        if (alive.current) setBusy(false);
      },
    );
  }
  async function close() {
    await attempt(
      async () => {
        await call("terminal_close", { id: terminalRef.current });
        terminalRef.current = "";
        setTerminal("");
        setAuthName("");
        void refresh();
      },
      (e) => {
        setError(
          errorMessage(
            e,
            t("Couldn't change the MCP server settings.", "MCP 서버 설정을 바꾸지 못했어요."),
          ),
        );
      },
    );
  }
  return (
    <section className="tool-pane mcp-panel">
      <header>
        <div className="inline-flex items-center gap-2">
          <h2>{t("MCP connections", "MCP 연결")}</h2>
          {activeClaudeDisplay && <Badge variant="outline">{activeClaudeDisplay.label}</Badge>}
        </div>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("Refresh MCP connections", "MCP 연결 새로고침")}
          disabled={busy || !local || !!terminal}
          onClick={() => void refresh()}
        >
          <RefreshCw />
        </Button>
      </header>
      <p>
        {t(
          "Check the connections you used in Claude Code and sign in.",
          "Claude Code에서 쓰던 연결을 확인하고 로그인해요.",
        )}
      </p>
      <Select
        label={t("MCP project", "MCP 프로젝트")}
        value={pid || ""}
        disabled={!!terminal || busy}
        onValueChange={setSelected}
        options={data.allProjects.map((p) => ({ value: p.id, label: p.name }))}
      />
      {!local && (
        <p>
          {t(
            "Sign in from the installed T2E Mac app.",
            "인증은 설치된 T2E Mac 앱에서 진행해 주세요.",
          )}
        </p>
      )}
      <ErrorLine>{error}</ErrorLine>
      {terminal ? (
        <div className="mcp-auth">
          <h3>{t("Sign in to {name}", "{name} 로그인", { name: authName })}</h3>
          <p>
            {t(
              "Review and approve the permissions in the browser that opened. When sign-in is done, close the window below to refresh the connection. It applies from the next request.",
              "열린 브라우저에서 권한을 확인하고 승인해 주세요. 인증이 끝나면 아래 창을 닫아 연결 상태를 갱신하세요. 이후 보내는 요청부터 적용돼요.",
            )}
          </p>
          <OriginalTerminal id={terminal} closeOnUnmount={false} onClose={() => void close()} />
        </div>
      ) : (
        <>
          {busy && <output>{t("Checking connections…", "연결 확인 중…")}</output>}
          {!busy && local && !error && !servers.length && (
            <p>
              {t("No MCP connections in this project.", "이 프로젝트에 등록된 MCP 연결이 없어요.")}
            </p>
          )}
          <ul className="mcp-server-list">
            {servers.map((server) => (
              <li key={server.name}>
                <div>
                  <strong>{server.name}</strong>
                  <span>
                    {statusLabels(t)[server.status] || t("Check status", "상태 확인 필요")}
                    {toolCount(t, server)}
                  </span>
                </div>
                {server.canAuthenticate && (
                  <Button variant="outline" disabled={busy} onClick={() => void login(server)}>
                    {server.status === "connected"
                      ? t("Sign in again", "다시 인증")
                      : t("Sign in", "로그인")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
