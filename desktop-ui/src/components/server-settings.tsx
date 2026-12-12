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
import { attempt } from "@/lib/attempt";
import type { Connector } from "@/lib/connector-spec";
import { errorMessage } from "@/lib/error-text";
import { ALL, currentOrg, useOrganizations } from "@/lib/orgs";
import { type FormEvent, useRef, useState } from "react";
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
      <span className="settings-label">{place.name}</span>
      <span className="settings-hint">{formatWorkerSource(place, connectors)}</span>
      <Button
        variant="ghost"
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
    <section className="settings-section server-settings">
      <h3>클라우드 서버</h3>
      <p className="settings-hint">
        클라우드 서버 연결은 선택 사항이에요. 연결하지 않으면 모든 일이 이 Mac에서 돌아요. 클라우드
        서버는 AI를 돌리지 않고, AI 없이 도는 루틴과 상시 애드온만 Mac이 꺼져 있어도 실행해요.
      </p>
      {orgs.length > 1 && (
        <div className="settings-row">
          <span className="settings-label">조직</span>
          <Select
            label="클라우드 서버를 연결할 조직"
            value={org}
            onValueChange={setPicked}
            options={orgs.map((row) => ({ value: row.id, label: row.name }))}
          />
        </div>
      )}
      <OrganizationServers key={org} org={org} />
    </section>
  );
}

function OrganizationServers({ org }: { org: string }) {
  const remote = servers(useWorkerLocations(org));
  const hosts = useDiscoveredHosts(org);
  const [connectorId, setConnectorId] = useState(DIRECT_WORKER_SOURCE);
  const [accountId, setAccountId] = useState("");
  const [host, setHost] = useState("");
  const [manualAlias, setManualAlias] = useState("");
  const [customName, setCustomName] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const manual = !hosts.length || host === MANUAL_HOST_OPTION;
  const selected = hosts.find((item) => item.alias === host);
  const alias = manual ? manualAlias : (selected?.alias ?? "");
  const name = customName ?? selected?.alias.slice(0, 80) ?? "";
  const act = (work: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError("");
    setStatus("");
    void attempt(
      work,
      (e) => setError(errorMessage(e, "서버 설정을 저장하지 못했어요.")),
      () => {
        lock.current = false;
        setBusy(false);
      },
    );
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
      {error && <p role="alert">{error}</p>}
      {status && <output>{status}</output>}
      {remote.length ? (
        <ul className="server-list" aria-label="연결된 클라우드 서버">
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
        <p className="settings-hint">연결된 클라우드 서버가 없어요.</p>
      )}
      <form className="server-form" aria-label="클라우드 서버 연결" onSubmit={connect}>
        <label>
          클라우드 커넥터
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
        </label>
        {connectorId !== DIRECT_WORKER_SOURCE && (
          <label>
            계정 ID (선택)
            <Input
              maxLength={128}
              disabled={busy}
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
            />
          </label>
        )}
        {hosts.length > 0 && (
          <label>
            연결할 서버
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
          </label>
        )}
        <label>
          클라우드 서버 이름
          <Input
            required
            disabled={busy}
            maxLength={80}
            value={name}
            onChange={(e) => setCustomName(e.target.value)}
          />
        </label>
        {manual && (
          <label>
            SSH 호스트 별칭
            <Input
              required
              disabled={busy}
              maxLength={128}
              value={manualAlias}
              onChange={(e) => setManualAlias(e.target.value)}
            />
          </label>
        )}
        <Button type="submit" disabled={busy || !org || !alias || !name.trim()}>
          클라우드 서버 연결
        </Button>
      </form>
    </>
  );
}
