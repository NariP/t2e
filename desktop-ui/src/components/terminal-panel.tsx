import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage, optionalRead } from "@/lib/error-text";
import { signals } from "@/lib/signals";
import { takeTerminalFocus } from "@/lib/terminal-focus";
import { useAction } from "@/lib/use-action";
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
function terminalLabel(t: Text, item: Item, order: number) {
  const name = item.provider === "shell" ? t("Shell", "셸") : item.provider;
  return item.running
    ? `${name} ${order}`
    : t("{name} {order} · Stopped", "{name} {order} · 종료됨", { name, order });
}
const KEY_NAME = /^[A-Z][A-Z0-9_]*_(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|CREDENTIALS)$/;
export function TerminalPanel({ scope, active }: { scope: string; active: boolean }) {
  const t = useText();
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
  const { busy, error, run: execute, setError } = useAction("");
  const pid = projectId || data.assistantProjects[0]?.id || data.projects[0]?.id;
  const projectOrg =
    data.allProjects.find((p) => p.id === pid)?.org || (org && org !== "all" ? org : "");
  const local = nativeWorkspace && !remoteWorkspace;
  const loadKeys = useCallback(async () => {
    if (!local || !projectOrg) {
      setAccounts([]);
      return;
    }
    const rows = await optionalRead(call("vault_accounts", { org: projectOrg }));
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
  async function refresh(projectId = pid) {
    if (!projectId || !local) return;
    await attempt(
      async () => {
        const rows = await poll("terminal_list", { projectId });
        setItems(rows);
        const focus = takeTerminalFocus(
          projectId,
          rows.map((row) => row.id),
        );
        setSelected(
          (old) => focus || (rows.some((row) => row.id === old) ? old : rows.at(-1)?.id || ""),
        );
        setError("");
      },
      (e) => {
        setError(
          errorMessage(
            e,
            t("Couldn't finish the terminal action.", "터미널 작업을 마치지 못했어요."),
          ),
        );
      },
    );
  }
  const onRefresh = useEffectEvent((projectId: string) => refresh(projectId));
  const visible = useWindowVisible();
  useEffect(() => {
    if (active && visible && pid) void onRefresh(pid);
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
    await execute(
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
        const id = await call("terminal_start", args);
        await refresh();
        setSelected(id);
      },
      (e) =>
        errorMessage(
          e,
          t("Couldn't finish the terminal action.", "터미널 작업을 마치지 못했어요."),
        ),
    );
  }
  async function close() {
    await attempt(
      async () => {
        await call("terminal_close", { id: selected });
        await refresh();
      },
      (e) => {
        setError(
          errorMessage(
            e,
            t("Couldn't finish the terminal action.", "터미널 작업을 마치지 못했어요."),
          ),
        );
      },
    );
  }
  return (
    <section className="tool-pane terminal-panel">
      <div className="terminal-panel-heading">
        <h2>{t("Terminal", "터미널")}</h2>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("Refresh terminals", "터미널 새로고침")}
          onClick={() => void refresh()}
        >
          <RefreshCw />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          aria-label={t("New terminal", "새 터미널")}
          disabled={!pid || !local || busy}
          onClick={() => void start()}
        >
          <Plus />
        </Button>
      </div>
      <Select
        label={t("Terminal project", "터미널 프로젝트")}
        value={pid || ""}
        onValueChange={setProjectId}
        options={data.allProjects.map((p) => ({ value: p.id, label: p.name }))}
      />
      {local && (
        <details className="terminal-keys">
          <summary>
            {chosenKeys.length > 0
              ? t("Inject keys as environment variables ({count})", "환경 변수 키 주입 ({count})", {
                  count: chosenKeys.length,
                })
              : t("Inject keys as environment variables", "환경 변수 키 주입")}
          </summary>
          <div className="terminal-keys-body">
            <small>
              {t(
                "The chosen vault keys go into newly opened shells only, as environment variables, and are hidden in terminal output.",
                "선택한 금고 키는 새로 여는 셸에만 환경 변수로 들어가고, 터미널 출력에서는 가려져요.",
              )}
            </small>
            {accounts.length > 0 ? (
              <>
                <div className="terminal-keys-form">
                  <Input
                    aria-label={t("Environment variable name", "환경 변수 이름")}
                    placeholder={t("e.g. API_KEY", "예: API_KEY")}
                    value={keyName}
                    onChange={(e) => setKeyName(e.target.value)}
                  />
                  <Select
                    label={t("Key to inject", "주입할 키")}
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
                    {t("Add key", "키 추가")}
                  </Button>
                </div>
                {chosenKeys.length > 0 && (
                  <ul
                    className="terminal-keys-list"
                    aria-label={t("Environment variables to inject", "주입할 환경 변수")}
                  >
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
                          {t("Remove", "제거")}
                        </Button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              <small>
                {t(
                  "No API keys in this organization can be injected.",
                  "이 조직에서 주입할 수 있는 API 키가 없어요.",
                )}
              </small>
            )}
          </div>
        </details>
      )}
      {!local && (
        <p>
          {t(
            "The terminal is available in the installed T2E Mac app.",
            "터미널은 설치한 T2E Mac 앱에서 사용할 수 있어요.",
          )}
        </p>
      )}
      {items.length > 1 && (
        <Select
          label={t("Open terminals", "열린 터미널")}
          value={selected}
          onValueChange={setSelected}
          options={items.map((item, i) => ({
            value: item.id,
            label: terminalLabel(t, item, i + 1),
          }))}
        />
      )}
      <ErrorLine>{error}</ErrorLine>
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
            <p>
              {t(
                "Runs commands in the project folder. Terminals opened from chat show here too.",
                "프로젝트 폴더에서 명령을 실행해요. 채팅에서 연 터미널도 여기에 표시돼요.",
              )}
            </p>
            <Button disabled={!pid || busy} onClick={() => void start()}>
              {t("Open terminal", "터미널 열기")}
            </Button>
          </div>
        )
      )}
    </section>
  );
}
