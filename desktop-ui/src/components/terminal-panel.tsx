import { attempt } from "@/lib/attempt";
import { errorMessage, optionalRead } from "@/lib/error-text";
import { signals } from "@/lib/signals";
import { takeTerminalFocus } from "@/lib/terminal-focus";
import { useVisibleInterval, useWindowVisible } from "@/lib/use-event";
import { useWorkspaceProjects } from "@/lib/use-workspace";
import { call, nativeWorkspace, poll, remoteWorkspace } from "@/lib/workspace";
import { Plus, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useEffectEvent, useState } from "react";
import { OriginalTerminal } from "./session-command-panel";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
type Item = { id: string; provider: string; running: boolean };
type VaultKey = {
  id: string;
  label: string;
  service: string;
  kind: string;
  archived: boolean;
  hasSecret: boolean;
};
type ChosenKey = { name: string; accountId: string; label: string };
const KEY_NAME = /^[A-Z][A-Z0-9_]*_(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|CREDENTIALS)$/;
export function TerminalPanel({ scope, active }: { scope: string; active: boolean }) {
  const [org = "", location = "", scopedProject = ""] = scope.split(":");
  const data = useWorkspaceProjects(org);
  const [projectId, setProjectId] = useState(
    ["project", "assistant"].includes(location) ? scopedProject : "",
  );
  const [items, setItems] = useState<Item[]>([]);
  const [selected, setSelected] = useState("");
  const [accounts, setAccounts] = useState<VaultKey[]>([]);
  const [chosenKeys, setChosenKeys] = useState<ChosenKey[]>([]);
  const [keyName, setKeyName] = useState("");
  const [keyAccountId, setKeyAccountId] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pid = projectId || data.assistantProjects[0]?.id || data.projects[0]?.id;
  const projectOrg =
    data.allProjects.find((p) => p.id === pid)?.org || (org && org !== "all" ? org : "");
  const local = nativeWorkspace && !remoteWorkspace;
  const loadKeys = useCallback(async () => {
    if (!local || !projectOrg) {
      setAccounts([]);
      return;
    }
    const rows = await optionalRead(call<VaultKey[]>("vault_accounts", { org: projectOrg }));
    if (rows) {
      setAccounts(rows.filter((a) => !a.archived && a.hasSecret && a.kind === "api-key"));
    }
  }, [local, projectOrg]);
  useEffect(() => {
    setChosenKeys([]);
    setKeyAccountId("");
    if (active) void loadKeys();
  }, [active, loadKeys]);
  signals.vaultChange.useOn(() => void loadKeys(), active && local && !!projectOrg);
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
  const trimmedName = keyName.trim();
  const activeAccount =
    accounts.find((a) => a.id === keyAccountId) ??
    accounts.find((a) => !chosenKeys.some((k) => k.accountId === a.id)) ??
    accounts[0];
  const canAddKey =
    !!activeAccount &&
    trimmedName.length <= 100 &&
    KEY_NAME.test(trimmedName) &&
    chosenKeys.length < 8 &&
    !chosenKeys.some((k) => k.name === trimmedName || k.accountId === activeAccount.id);
  function addKey() {
    if (!canAddKey || !activeAccount) return;
    setChosenKeys((prev) => [
      ...prev,
      { name: trimmedName, accountId: activeAccount.id, label: activeAccount.label },
    ]);
    setKeyName("");
    setKeyAccountId("");
  }
  async function start() {
    if (!pid) return;
    setBusy(true);
    await attempt(
      async () => {
        const args: Record<string, unknown> = {
          projectId: pid,
          provider: "shell",
          sessionId: null,
          permission: "ask",
          remoteControl: false,
        };
        if (chosenKeys.length > 0) {
          args.envSecrets = chosenKeys.map(({ name, accountId }) => ({ name, accountId }));
        }
        const id = await call<string>("terminal_start", args);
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
      {local && (
        <details className="terminal-keys">
          <summary>
            {chosenKeys.length > 0
              ? `환경 변수 키 주입 (${chosenKeys.length})`
              : "환경 변수 키 주입"}
          </summary>
          <div className="terminal-keys-body">
            <small>
              선택한 금고 키는 새로 여는 셸에만 환경 변수로 들어가고, 터미널 출력에서는 가려져요.
            </small>
            {accounts.length > 0 ? (
              <>
                <div className="terminal-keys-form">
                  <Input
                    aria-label="환경 변수 이름"
                    placeholder="예: API_KEY"
                    value={keyName}
                    onChange={(e) => setKeyName(e.target.value)}
                  />
                  <Select
                    label="주입할 키"
                    compact
                    value={activeAccount?.id || ""}
                    onValueChange={setKeyAccountId}
                    options={accounts.map((a) => ({
                      value: a.id,
                      label: `${a.label} · ${a.service}`,
                    }))}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={!canAddKey}
                    onClick={addKey}
                  >
                    키 추가
                  </Button>
                </div>
                {chosenKeys.length > 0 && (
                  <ul className="terminal-keys-list" aria-label="주입할 환경 변수">
                    {chosenKeys.map((entry) => (
                      <li key={entry.name}>
                        <span>
                          <code>{entry.name}</code> · {entry.label}
                        </span>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() =>
                            setChosenKeys((prev) => prev.filter((k) => k.name !== entry.name))
                          }
                        >
                          제거
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              <small>이 조직에서 주입할 수 있는 API 키가 없어요.</small>
            )}
          </div>
        </details>
      )}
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
