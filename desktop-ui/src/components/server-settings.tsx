import { ErrorLine } from "@/components/ui/error-line";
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
  buildWorkerConnectPayload,
  discoveredHostOptions,
  formatWorkerSource,
  workerConnectorOptions,
} from "@/features/jobs/worker-policy";
import type { Connector } from "@/lib/connector-spec";
import { errorMessage } from "@/lib/error-text";
import { ALL, currentOrg, useOrganizations } from "@/lib/orgs";
import { useAction } from "@/lib/use-action";
import { type FormEvent, useState } from "react";
import builtin from "../../connectors/registry.json";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";

const connectors = builtin as Connector[];
const connectorOptions = workerConnectorOptions(connectors);

function ConnectedServerRow({
  place,
  busy,
  onDisconnect,
}: {
  place: Location;
  busy: boolean;
  onDisconnect: () => void;
}) {
  return (
    <li className="settings-row">
      <div className="settings-label">
        <span className="inline-flex flex-wrap items-center gap-1.5">
          <span>{place.name}</span>
          <span className="settings-pill is-ok">연결됨</span>
        </span>
        <small>{formatWorkerSource(place, connectors)}</small>
      </div>
      <Button
        variant="outline"
        size="sm"
        disabled={busy}
        aria-label={`${place.name} 연결 해제`}
        onClick={onDisconnect}
      >
        연결 해제
      </Button>
    </li>
  );
}

export function ServerSettings() {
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
            label="클라우드 서버를 연결할 조직"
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
  const remote = servers(useWorkerLocations(org));
  const hosts = useDiscoveredHosts(org);
  const [connectorId, setConnectorId] = useState(DIRECT_WORKER_SOURCE);
  const [accountId, setAccountId] = useState("");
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
    void execute(work, (e) => errorMessage(e, "서버 설정을 저장하지 못했어요."));
  };
  const connect = (e: FormEvent) => {
    e.preventDefault();
    if (!org || !alias || !name.trim()) return;
    act(async () => {
      await worker(
        buildWorkerConnectPayload({ organization: org, name, alias, connectorId, accountId }),
      );
      setStatus(`${name.trim()} 클라우드 서버를 연결했어요`);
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
            <h3>클라우드 서버 (선택)</h3>
            <p className="settings-hint">
              연결하지 않아도 모든 일은 이 Mac에서 돕니다. 클라우드 서버는 Mac이 꺼져 있을 때 상시
              루틴과 애드온을 대신 돌립니다.
            </p>
          </div>
          {orgPicker}
        </div>
        <ErrorLine>{error}</ErrorLine>
        {status && <output className="settings-hint">{status}</output>}
        <div className="settings-card overflow-hidden">
          {remote.length ? (
            <ul className="server-list divide-y divide-border" aria-label="연결된 클라우드 서버">
              {remote.map((place) => (
                <ConnectedServerRow
                  key={place.id}
                  place={place}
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
              <p className="settings-hint">연결된 클라우드 서버가 없어요.</p>
            </div>
          )}
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-group-head">
          <div className="settings-head-group">
            <h3>새 클라우드 서버 연결</h3>
            <p className="settings-hint">
              감지된 SSH 호스트를 고르거나 별칭을 입력해 조직 워커로 붙입니다.
            </p>
          </div>
        </div>
        <form
          className="settings-card divide-y divide-border overflow-hidden"
          aria-label="클라우드 서버 연결"
          onSubmit={connect}
        >
          <div className="settings-row">
            <span className="settings-label">
              클라우드 커넥터
              <small>연결 방식과 사용할 클라우드 공급자를 선택합니다.</small>
            </span>
            <Select
              label="클라우드 커넥터"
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
            <label className="settings-row">
              <span className="settings-label">계정 ID (선택)</span>
              <Input
                className="max-w-56"
                maxLength={128}
                disabled={busy}
                value={accountId}
                onChange={(e) => setAccountId(e.target.value)}
              />
            </label>
          )}
          {hosts.length > 0 && (
            <div className="settings-row">
              <span className="settings-label">
                연결할 서버
                <small>SSH 설정에서 읽은 서버 또는 직접 입력</small>
              </span>
              <Select
                label="연결할 서버"
                required
                disabled={busy}
                value={host}
                options={discoveredHostOptions(hosts)}
                onValueChange={(next) => {
                  setHost(next);
                  if (!name.trim()) setCustomName(null);
                }}
              />
            </div>
          )}
          <div className="settings-row">
            <span className="settings-label">
              클라우드 서버 이름
              <small>목록에 표시할 이름 (예: tokyo-worker-01)</small>
            </span>
            <label className="w-full max-w-56">
              <span className="sr-only">클라우드 서버 이름</span>
              <Input
                required
                disabled={busy}
                maxLength={80}
                value={name}
                placeholder="tokyo-worker-01"
                onChange={(e) => setCustomName(e.target.value)}
              />
            </label>
          </div>
          {manual && (
            <div className="settings-row">
              <span className="settings-label">
                SSH 호스트 별칭
                <small>~/.ssh/config 에 정의된 Host 별칭</small>
              </span>
              <label className="w-full max-w-56">
                <span className="sr-only">SSH 호스트 별칭</span>
                <Input
                  required
                  disabled={busy}
                  maxLength={128}
                  value={manualAlias}
                  placeholder="prod-tokyo"
                  onChange={(e) => setManualAlias(e.target.value)}
                />
              </label>
            </div>
          )}
          <div className="flex items-center justify-end px-4 py-3">
            <Button type="submit" size="sm" disabled={busy || !org || !alias || !name.trim()}>
              클라우드 서버 연결
            </Button>
          </div>
        </form>
      </section>
    </>
  );
}
