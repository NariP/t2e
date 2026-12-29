import { ErrorLine } from "@/components/ui/error-line";
import type { Artifact } from "@/features/artifacts/author";
import { library } from "@/features/artifacts/client";
import {
  type Location,
  servers,
  useDiscoveredHosts,
  useWorkerLocations,
  worker,
} from "@/features/jobs/worker";
import {
  DIRECT_WORKER_SOURCE,
  MANUAL_HOST_OPTION,
  type WorkerAccount,
  buildWorkerConnectPayload,
  discoveredHostOptions,
  formatWorkerSource,
  mergeWorkerSourceConnectors,
  workerAccountOptions,
  workerConnectorOptions,
} from "@/features/jobs/worker-policy";
import { useText } from "@/features/organizations/language";
import type { Connector } from "@/lib/connector-spec";
import { builtinConnectors } from "@/lib/connector-text";
import { errorMessage, ignoreOptional } from "@/lib/error-text";
import { ALL, currentOrg, useOrganizations } from "@/lib/orgs";
import { signals } from "@/lib/signals";
import { useAction } from "@/lib/use-action";
import { useConnectorCatalog } from "@/lib/use-connector-catalog";
import { call, nativeWorkspace } from "@/lib/workspace";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";

function useWorkerSources(org: string) {
  const [rawCatalog, setCatalog] = useState<Connector[]>(builtinConnectors);
  const catalog = useConnectorCatalog(rawCatalog);
  const [artifacts, setArtifacts] = useState<Artifact[]>([]);
  const [accounts, setAccounts] = useState<WorkerAccount[]>([]);
  const refresh = useCallback(() => {
    if (!nativeWorkspace || !org) return;
    ignoreOptional(call("connector_catalog").then(setCatalog));
    ignoreOptional(library.list({ org }).then(setArtifacts));
    ignoreOptional(call("vault_accounts", { org }).then(setAccounts));
  }, [org]);
  useEffect(() => {
    refresh();
  }, [refresh]);
  signals.connectorsChange.useOn(refresh);
  signals.vaultChange.useOn(refresh);
  signals.addonsChange.useOn(refresh);
  signals.workspaceChange.useOn(refresh);
  const sources = mergeWorkerSourceConnectors(catalog, artifacts);
  return { sources, accounts };
}

function ConnectedServerRow({
  place,
  sources,
  accounts,
  busy,
  onDisconnect,
}: {
  place: Location;
  sources: Connector[];
  accounts: WorkerAccount[];
  busy: boolean;
  onDisconnect: () => void;
}) {
  const t = useText();
  return (
    <li className="settings-row">
      <div className="settings-label">
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <span>{place.name}</span>
          <span className="settings-pill is-ok">{t("Connected", "연결됨")}</span>
        </span>
        <small>{formatWorkerSource(t, place, sources, accounts)}</small>
      </div>
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        aria-label={t("Disconnect {name}", "{name} 연결 해제", { name: place.name })}
        onClick={onDisconnect}
      >
        {t("Disconnect", "연결 해제")}
      </Button>
    </li>
  );
}

export function ServerSettings() {
  const t = useText();
  const orgs = useOrganizations();
  const [picked, setPicked] = useState(() => (currentOrg !== ALL ? currentOrg : ""));
  const org = orgs.some((row) => row.id === picked) ? picked : (orgs[0]?.id ?? "");
  return (
    <OrganizationServers
      key={org}
      org={org}
      orgPicker={
        orgs.length > 1 ? (
          <Select
            label={t("Organization to connect the cloud server to", "클라우드 서버를 연결할 조직")}
            value={org}
            onValueChange={setPicked}
            options={orgs.map((row) => ({ value: row.id, label: row.name }))}
          />
        ) : null
      }
    />
  );
}

function OrganizationServers({
  org,
  orgPicker,
}: {
  org: string;
  orgPicker: React.ReactNode;
}) {
  const t = useText();
  const remote = servers(useWorkerLocations(org));
  const hosts = useDiscoveredHosts(org);
  const { sources, accounts } = useWorkerSources(org);
  const connectorOptions = workerConnectorOptions(t, sources);
  const [connectorId, setConnectorId] = useState(DIRECT_WORKER_SOURCE);
  const [accountId, setAccountId] = useState("");
  const accountOptions = workerAccountOptions(accounts, connectorId, t("None", "선택 안 함"));
  const hasMatchingAccounts = accountOptions.length > 1;
  const [host, setHost] = useState("");
  const [manualAlias, setManualAlias] = useState("");
  const [customName, setCustomName] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const { busy, error, run: execute } = useAction("");
  const manual = !hosts.length || host === MANUAL_HOST_OPTION;
  const selected = hosts.find((item) => item.alias === host);
  const alias = manual ? manualAlias : (selected?.alias ?? "");
  const name = customName ?? selected?.alias.slice(0, 80) ?? "";
  const act = (work: () => Promise<void>) => {
    setStatus("");
    void execute(work, (e) =>
      errorMessage(e, {
        en: "Could not save the server settings.",
        ko: "서버 설정을 저장하지 못했어요.",
      }),
    );
  };
  const connect = (e: FormEvent) => {
    e.preventDefault();
    if (!org || !alias || !name.trim()) return;
    act(async () => {
      await worker(
        buildWorkerConnectPayload({ organization: org, name, alias, connectorId, accountId }),
      );
      setStatus(
        t("Connected the {name} cloud server", "{name} 클라우드 서버를 연결했어요", {
          name: name.trim(),
        }),
      );
      setCustomName(null);
      setManualAlias("");
      setHost("");
      setAccountId("");
      setConnectorId(DIRECT_WORKER_SOURCE);
    });
  };
  return (
    <>
      <section className="settings-section server-settings">
        <div className="settings-group-head">
          <div className="settings-head-group">
            <h3>{t("Cloud server (optional)", "클라우드 서버 (선택)")}</h3>
            <p className="settings-hint">
              {t(
                "Without it, everything runs on this Mac. A cloud server runs always-on routines and add-ons while the Mac is off.",
                "연결하지 않아도 모든 일은 이 Mac에서 돕니다. 클라우드 서버는 Mac이 꺼져 있을 때 상시 루틴과 애드온을 대신 돌립니다.",
              )}
            </p>
          </div>
          {orgPicker}
        </div>
        <ErrorLine>{error}</ErrorLine>
        {status && <output className="settings-hint">{status}</output>}
        <div className="settings-card overflow-hidden">
          {remote.length ? (
            <ul
              className="server-list divide-y divide-border"
              aria-label={t("Connected cloud servers", "연결된 클라우드 서버")}
            >
              {remote.map((place) => (
                <ConnectedServerRow
                  key={place.id}
                  place={place}
                  sources={sources}
                  accounts={accounts}
                  busy={busy}
                  onDisconnect={() =>
                    act(async () => {
                      await worker({ kind: "disconnect", organization: org, location: place.id });
                    })
                  }
                />
              ))}
            </ul>
          ) : (
            <div className="settings-row">
              <p className="settings-hint">
                {t("No connected cloud servers.", "연결된 클라우드 서버가 없어요.")}
              </p>
            </div>
          )}
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-group-head">
          <div className="settings-head-group">
            <h3>{t("Connect a new cloud server", "새 클라우드 서버 연결")}</h3>
            <p className="settings-hint">
              {t(
                "Choose a detected SSH host or enter an alias to add it as the organization's worker.",
                "감지된 SSH 호스트를 고르거나 별칭을 입력해 조직 워커로 붙입니다.",
              )}
            </p>
          </div>
        </div>
        <form
          className="settings-card overflow-hidden"
          aria-label={t("Connect cloud server", "클라우드 서버 연결")}
          onSubmit={connect}
        >
          <div className="settings-row">
            <span className="settings-label">
              {t("Cloud connector", "클라우드 커넥터")}
              <small>
                {t(
                  "Records the cloud provider and organization account alongside connecting to t2e-worker via the chosen SSH alias.",
                  "클라우드 공급자와 조직 계정을 출처로 기록하고, 선택한 SSH 별칭의 t2e-worker에 연결합니다.",
                )}
              </small>
            </span>
            <Select
              label={t("Cloud connector", "클라우드 커넥터")}
              value={connectorId}
              options={connectorOptions}
              disabled={busy}
              onValueChange={(id) => {
                setConnectorId(id);
                setAccountId("");
              }}
            />
          </div>
          {connectorId !== DIRECT_WORKER_SOURCE && (
            <div className="settings-row">
              <span className="settings-label">
                {t("Account (optional)", "계정 선택 (선택)")}
                {!hasMatchingAccounts && (
                  <small>
                    {t(
                      "No saved accounts for this connector in this organization.",
                      "이 조직의 금고에 등록된 계정이 없어요.",
                    )}
                  </small>
                )}
              </span>
              <Select
                label={t("Account (optional)", "계정 선택 (선택)")}
                value={accountId}
                options={accountOptions}
                disabled={busy || !hasMatchingAccounts}
                onValueChange={setAccountId}
              />
            </div>
          )}
          {hosts.length > 0 && (
            <div className="settings-row">
              <span className="settings-label">
                {t("Server to connect", "연결할 서버")}
                <small>
                  {t(
                    "A server read from your SSH settings, or enter one",
                    "SSH 설정에서 읽은 서버 또는 직접 입력",
                  )}
                </small>
              </span>
              <Select
                label={t("Server to connect", "연결할 서버")}
                required
                disabled={busy}
                value={host}
                options={discoveredHostOptions(t, hosts)}
                onValueChange={(next) => {
                  setHost(next);
                  if (!name.trim()) setCustomName(null);
                }}
              />
            </div>
          )}
          <div className="settings-row">
            <span className="settings-label">
              {t("Cloud server name", "클라우드 서버 이름")}
              <small>
                {t(
                  "Name shown in the list (e.g. tokyo-worker-01)",
                  "목록에 표시할 이름 (예: tokyo-worker-01)",
                )}
              </small>
            </span>
            <label className="w-full max-w-56">
              <span className="sr-only">{t("Cloud server name", "클라우드 서버 이름")}</span>
              <Input
                required
                disabled={busy}
                maxLength={80}
                value={name}
                placeholder={"tokyo-worker-01" as const}
                onChange={(e) => setCustomName(e.target.value)}
              />
            </label>
          </div>
          {manual && (
            <div className="settings-row">
              <span className="settings-label">
                {t("SSH host alias", "SSH 호스트 별칭")}
                <small>
                  {t("A Host alias defined in ~/.ssh/config", "~/.ssh/config 에 정의된 Host 별칭")}
                </small>
              </span>
              <label className="w-full max-w-56">
                <span className="sr-only">{t("SSH host alias", "SSH 호스트 별칭")}</span>
                <Input
                  required
                  disabled={busy}
                  maxLength={128}
                  value={manualAlias}
                  placeholder={"prod-tokyo" as const}
                  onChange={(e) => setManualAlias(e.target.value)}
                />
              </label>
            </div>
          )}
          <div className="flex items-center justify-end border-t border-border px-4 py-3">
            <Button type="submit" size="sm" disabled={busy || !org || !alias || !name.trim()}>
              {t("Connect cloud server", "클라우드 서버 연결")}
            </Button>
          </div>
        </form>
      </section>
    </>
  );
}
