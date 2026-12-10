import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { attempt } from "../../lib/attempt";
export type PhoneApprovalProps = {
  organization: string;
  connectorId: string;
  revision: number;
  account: string;
  runId: string;
  version: string;
  environment: number;
  language?: "en" | "ko";
};
type Device = {
  id: string;
  name: string;
  organization: string;
  writable: boolean;
  expires: number;
};
export function PhoneApprovalRequest(props: PhoneApprovalProps) {
  const ko = props.language === "ko";
  const [devices, setDevices] = useState<Device[] | null>(null);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  async function choose() {
    setBusy(true);
    setNotice("");
    await attempt(
      async () => {
        const status = await invoke<{ url: string | null; devices: Device[] }>("remote_control", {
          action: { kind: "status" },
        });
        if (!status.url)
          throw Error(
            ko ? "원격 기기에서 Tailscale을 켜 주세요." : "Enable Tailscale in Remote devices.",
          );
        const allowed = status.devices.filter(
          (d) =>
            d.organization === props.organization && d.writable && d.expires * 1000 > Date.now(),
        );
        if (!allowed.length)
          throw Error(
            ko
              ? "이 조직에 실행 권한이 있는 폰을 연결해 주세요."
              : "Pair a phone with permission to act in this organization.",
          );
        setDevices(allowed);
        setSelected(allowed[0].id);
      },
      async (cause) => {
        setNotice(String(cause));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  async function issue() {
    setBusy(true);
    setNotice("");
    await attempt(
      async () => {
        await invoke("remote_deployment_ticket", {
          request: {
            org: props.organization,
            device: selected,
            connectorId: props.connectorId,
            revision: props.revision,
            account: props.account,
            runId: String(props.runId),
            version: props.version,
            environment: props.environment,
          },
        });
        setDevices(null);
        setNotice(
          ko
            ? "선택한 폰에서 5분 안에 검토해 주세요."
            : "Review Deployment approvals on the selected phone within five minutes.",
        );
      },
      async (cause) => {
        setNotice(String(cause));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  return (
    <div>
      <Button variant="outline" disabled={busy} onClick={() => void choose()}>
        {ko ? "폰에서 승인 요청" : "Request phone approval"}
      </Button>
      {devices && (
        <div>
          <label>
            {ko ? "승인 기기" : "Approval device"}
            <select value={selected} onChange={(e) => setSelected(e.target.value)}>
              {devices.map((d) => (
                <option value={d.id} key={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <Button disabled={busy || !selected} onClick={() => void issue()}>
            {ko ? "승인 티켓 만들기" : "Create approval ticket"}
          </Button>{" "}
          <Button variant="ghost" onClick={() => setDevices(null)}>
            {ko ? "취소" : "Cancel"}
          </Button>
        </div>
      )}
      {notice && <output>{notice}</output>}
    </div>
  );
}
