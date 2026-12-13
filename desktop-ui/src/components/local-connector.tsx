import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { call, nativeWorkspace } from "@/lib/workspace";
import { useState } from "react";
import { useDirectory } from "../features/organizations/store";
import { EnergyControl } from "./energy-control";
import { Button } from "./ui/button";
type SystemStatus = {
  memoryBytes?: number | null;
  memoryUsed?: number | null;
  diskAvailable?: number | null;
  diskTotal?: number | null;
  batteryPercent?: number | null;
};
const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);
export function LocalConnector({ service, org }: { service: string; org: string }) {
  if (service === "keep-awake") return <EnergyControl />;
  if (service === "git-profiles") return <GitProfileSummary org={org} />;
  return <SystemStatusCard />;
}
function GitProfileSummary({ org }: { org: string }) {
  const { directory, error } = useDirectory();
  const profiles = directory?.git?.profiles.filter((p) => p.org === org) ?? [];
  return (
    <div className="tool-card">
      <h3>Git 프로필</h3>
      <p>
        이 조직에서 쓰는 Git 작성자와 계정입니다. 추가와 변경은 설정 → 조직 → Git 프로필에서 합니다.
      </p>
      {error && <p role="alert">{error}</p>}
      {profiles.length ? (
        profiles.map((p) => (
          <p key={p.id}>
            {p.name} · {p.email}
            {p.account ? ` · ${p.account}` : ""}
          </p>
        ))
      ) : (
        <p>아직 등록한 Git 프로필이 없어요.</p>
      )}
    </div>
  );
}
function SystemStatusCard() {
  const [data, setData] = useState<SystemStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function check() {
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        setData(await call<SystemStatus>("system_status", {}));
      },
      (e) => {
        setError(errorMessage(e, "로컬 커넥터를 실행하지 못했어요."));
      },
      () => {
        setBusy(false);
      },
    );
  }
  return (
    <div className="tool-card">
      <h3>시스템 상태</h3>
      <p>이 Mac의 디스크·메모리·배터리 상태를 읽습니다.</p>
      <div className="tool-controls">
        <Button disabled={!nativeWorkspace || busy} onClick={() => void check()}>
          상태 확인
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      {data?.diskTotal ? (
        <p>
          디스크 여유 {gb(data.diskAvailable ?? 0)} / {gb(data.diskTotal)} GB
        </p>
      ) : null}
      {data?.memoryBytes ? (
        <p>
          메모리 {gb(data.memoryUsed ?? 0)} / {gb(data.memoryBytes)} GB
        </p>
      ) : null}
      {data?.batteryPercent != null && <p>배터리 {data.batteryPercent}%</p>}
    </div>
  );
}
