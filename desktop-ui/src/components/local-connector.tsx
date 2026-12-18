import { ErrorLine } from "@/components/ui/error-line";
import { errorMessage } from "@/lib/error-text";
import { gigabytes } from "@/lib/format";
import { useAction } from "@/lib/use-action";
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
      <ErrorLine>{error}</ErrorLine>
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
  const { busy, error, run: execute } = useAction("");
  async function check() {
    await execute(
      async () => {
        setData(await call<SystemStatus>("system_status", {}));
      },
      (e) => errorMessage(e, "로컬 커넥터를 실행하지 못했어요."),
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
      <ErrorLine>{error}</ErrorLine>
      {data?.diskTotal ? (
        <p>
          디스크 여유 {gigabytes(data.diskAvailable ?? 0)} / {gigabytes(data.diskTotal)} GB
        </p>
      ) : null}
      {data?.memoryBytes ? (
        <p>
          메모리 {gigabytes(data.memoryUsed ?? 0)} / {gigabytes(data.memoryBytes)} GB
        </p>
      ) : null}
      {data?.batteryPercent != null && <p>배터리 {data.batteryPercent}%</p>}
    </div>
  );
}
