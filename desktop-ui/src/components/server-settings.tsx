import { servers, useWorkerLocations, worker, workersChanged } from "@/features/jobs/worker";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { ALL, currentOrg, useOrganizations } from "@/lib/orgs";
import { type FormEvent, useRef, useState } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";

export function ServerSettings() {
  const orgs = useOrganizations();
  const [picked, setPicked] = useState(() => (currentOrg !== ALL ? currentOrg : ""));
  const org = orgs.some((row) => row.id === picked) ? picked : (orgs[0]?.id ?? "");
  const remote = servers(useWorkerLocations(org || undefined));
  const [name, setName] = useState("");
  const [alias, setAlias] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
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
    act(async () => {
      await worker({ kind: "connect", organization: org, name, alias });
      workersChanged();
      setStatus(`${name.trim()} 클라우드 서버를 연결했어요`);
      setName("");
      setAlias("");
    });
  };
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
      {error && <p role="alert">{error}</p>}
      {status && <output>{status}</output>}
      {remote.length ? (
        <ul className="server-list" aria-label="연결된 클라우드 서버">
          {remote.map((place) => (
            <li key={place.id} className="settings-row">
              <span className="settings-label">{place.name}</span>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy}
                aria-label={`${place.name} 연결 해제`}
                onClick={() =>
                  act(async () => {
                    await worker({ kind: "disconnect", organization: org, location: place.id });
                    workersChanged();
                  })
                }
              >
                연결 해제
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="settings-hint">연결된 클라우드 서버가 없어요.</p>
      )}
      <form className="server-form" aria-label="클라우드 서버 연결" onSubmit={connect}>
        <label>
          클라우드 서버 이름
          <Input required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          SSH 호스트 별칭
          <Input
            required
            maxLength={128}
            value={alias}
            onChange={(e) => setAlias(e.target.value)}
          />
        </label>
        <Button type="submit" disabled={busy || !org}>
          클라우드 서버 연결
        </Button>
      </form>
    </section>
  );
}
