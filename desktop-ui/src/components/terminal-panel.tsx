import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { signals } from "@/lib/signals";
import { takeTerminalFocus } from "@/lib/terminal-focus";
import { useVisibleInterval, useWindowVisible } from "@/lib/use-event";
import { useWorkspaceProjects } from "@/lib/use-workspace";
import { call, nativeWorkspace, poll, remoteWorkspace } from "@/lib/workspace";
import { Plus, RefreshCw } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { OriginalTerminal } from "./session-command-panel";
import { Button } from "./ui/button";
import { Select } from "./ui/select";
type Item = { id: string; provider: string; running: boolean };
export function TerminalPanel({ scope, active }: { scope: string; active: boolean }) {
  const [org = "", location = "", scopedProject = ""] = scope.split(":");
  const data = useWorkspaceProjects(org);
  const [projectId, setProjectId] = useState(
    ["project", "assistant"].includes(location) ? scopedProject : "",
  );
  const [items, setItems] = useState<Item[]>([]);
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pid = projectId || data.assistantProjects[0]?.id || data.projects[0]?.id;
  const local = nativeWorkspace && !remoteWorkspace;
  async function refresh() {
    if (!pid || !local) return;
    await attempt(
      async () => {
        const rows = await poll<Item[]>("terminal_list", { projectId: pid });
        setItems(rows);
        const focus = takeTerminalFocus(
          pid,
          rows.map((t) => t.id),
        );
        setSelected(
          (old) => focus || (rows.some((t) => t.id === old) ? old : rows.at(-1)?.id || ""),
        );
        setError("");
      },
      (e) => {
        setError(errorMessage(e, "터미널 작업을 마치지 못했어요."));
      },
    );
  }
  const onRefresh = useEffectEvent(refresh);
  const visible = useWindowVisible();
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => {
    if (active && visible) void onRefresh();
  }, [active, pid, visible]);
  useVisibleInterval(() => void refresh(), 2000, { on: active, first: false });
  signals.terminalFocus.useOn(() => void refresh(), active);
  async function start() {
    if (!pid) return;
    setBusy(true);
    await attempt(
      async () => {
        const id = await call<string>("terminal_start", {
          projectId: pid,
          provider: "shell",
          sessionId: null,
          permission: "ask",
          remoteControl: false,
        });
        await refresh();
        setSelected(id);
      },
      (e) => {
        setError(errorMessage(e, "터미널 작업을 마치지 못했어요."));
      },
      () => {
        setBusy(false);
      },
    );
  }
  async function close() {
    await attempt(
      async () => {
        await call("terminal_close", { id: selected });
        await refresh();
      },
      (e) => {
        setError(errorMessage(e, "터미널 작업을 마치지 못했어요."));
      },
    );
  }
  return (
    <section className="tool-pane terminal-panel">
      <div className="terminal-panel-heading">
        <h2>터미널</h2>
        <Button
          variant="ghost"
          size="icon"
          aria-label="터미널 새로고침"
          onClick={() => void refresh()}
        >
          <RefreshCw size={15} />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label="새 터미널"
          disabled={!pid || !local || busy}
          onClick={() => void start()}
        >
          <Plus size={17} />
        </Button>
      </div>
      <Select
        label="터미널 프로젝트"
        value={pid || ""}
        onValueChange={setProjectId}
        options={data.allProjects.map((p) => ({ value: p.id, label: p.name }))}
      />
      {!local && <p>터미널은 설치한 T2E Mac 앱에서 사용할 수 있어요.</p>}
      {items.length > 1 && (
        <Select
          label="열린 터미널"
          value={selected}
          onValueChange={setSelected}
          options={items.map((t, i) => ({
            value: t.id,
            label: `${t.provider === "shell" ? "셸" : t.provider} ${i + 1}${t.running ? "" : " · 종료됨"}`,
          }))}
        />
      )}
      {error && <p role="alert">{error}</p>}
      {selected && active ? (
        <OriginalTerminal
          key={selected}
          id={selected}
          closeOnUnmount={false}
          onClose={() => void close()}
        />
      ) : (
        !selected &&
        local && (
          <div className="terminal-empty">
            <p>프로젝트 폴더에서 명령을 실행해요. 채팅에서 연 터미널도 여기에 표시돼요.</p>
            <Button disabled={!pid || busy} onClick={() => void start()}>
              터미널 열기
            </Button>
          </div>
        )
      )}
    </section>
  );
}
