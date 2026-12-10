import { invoke } from "@tauri-apps/api/core";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
import { useDirectory } from "../organizations/store";
import { ClientRequests } from "./ClientRequests";
import { SharePreview } from "./SharePreview";

type Device = {
  id: string;
  name: string;
  organization: string;
  writable: boolean;
  expires: number;
};
type Status = {
  url: string | null;
  devices: Device[];
  restoreOnLaunch?: boolean;
  restoreError?: string;
};
type Code = { code: string; expires: number };
type Action =
  | { kind: "status" | "enable" | "disable" }
  | { kind: "restoreOnLaunch"; enabled: boolean }
  | { kind: "revoke"; id: string }
  | { kind: "issue"; organization: string; writable: boolean };
const request = <T,>(action: Action) => invoke<T>("remote_control", { action });

export default function RemotePanel({ language }: { language: "en" | "ko" }) {
  const t = (en: string, ko: string) => (language === "ko" ? ko : en);
  const { directory, error: directoryError } = useDirectory();
  const [snapshot, setSnapshot] = useState<Status | null>(null);
  const [org, setOrg] = useState("");
  const [mode, setMode] = useState("read");
  const [ticket, setTicket] = useState<Code | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);
  const orgLabel = useId();
  const modeLabel = useId();
  const selected = org || directory?.current || directory?.organizations[0]?.id || "";
  const available = directory?.organizations.some((o) => o.id === selected);
  useEffect(() => {
    let active = true;
    const revision = latest.current;
    request<Status>({ kind: "status" })
      .then((value) => {
        if (active && latest.current === revision) setSnapshot(value);
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, []);
  useEffect(() => {
    if (!ticket) return;
    const timer = window.setTimeout(
      () => setTicket(null),
      Math.max(0, ticket.expires * 1000 - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [ticket]);
  async function run(action: Action) {
    if (busy) return;
    ++latest.current;
    setError("");
    setBusy(true);
    setTicket(null);
    await attempt(
      async () => {
        if (action.kind === "issue") setTicket(await request<Code>(action));
        else setSnapshot(await request<Status>(action));
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  function issue(event: FormEvent) {
    event.preventDefault();
    if (available) void run({ kind: "issue", organization: selected, writable: mode === "write" });
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Remote devices", "원격 기기")}</CardTitle>
      </CardHeader>
      <CardContent>
        {(error || directoryError) && <p role="alert">{error || directoryError}</p>}
        <Button
          disabled={busy || !snapshot}
          onClick={() => run({ kind: snapshot?.url ? "disable" : "enable" })}
        >
          {snapshot?.url
            ? t("Turn off remote access", "원격 연결 끄기")
            : t("Enable Tailscale remote access", "Tailscale 원격 연결 켜기")}
        </Button>
        {snapshot?.restoreError && <p role="alert">{snapshot.restoreError}</p>}
        {(snapshot?.url || snapshot?.restoreOnLaunch) && (
          <label>
            <input
              type="checkbox"
              checked={!!snapshot?.restoreOnLaunch}
              disabled={busy}
              onChange={(e) => void run({ kind: "restoreOnLaunch", enabled: e.target.checked })}
            />
            {t("Restore private access when this app opens", "앱을 열 때 비공개 원격 연결 복원")}
          </label>
        )}
        {snapshot?.url && (
          <>
            <p>
              {t(
                "Open this address on a phone on the same tailnet.",
                "같은 Tailscale 네트워크의 폰에서 이 주소를 여세요.",
              )}{" "}
              <code>{snapshot.url}</code>
            </p>
            <form onSubmit={issue}>
              <Label htmlFor={orgLabel}>{t("Organization", "조직")}</Label>
              <Select
                id={orgLabel}
                value={selected}
                onChange={(e) => {
                  setOrg(e.target.value);
                  setTicket(null);
                }}
              >
                {directory?.organizations.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </Select>
              <Label htmlFor={modeLabel}>{t("Device access", "기기 권한")}</Label>
              <Select
                id={modeLabel}
                value={mode}
                onChange={(e) => {
                  setMode(e.target.value);
                  setTicket(null);
                }}
              >
                <option value="read">{t("Read only", "조회 전용")}</option>
                <option value="write">{t("Allow actions", "실행 허용")}</option>
              </Select>
              <Button type="submit" disabled={busy || !available}>
                {t("Create a five-minute code", "5분 연결 코드 발급")}
              </Button>
            </form>
            {available &&
              snapshot.devices.some(
                (d) => d.organization === selected && d.writable && d.expires * 1000 > Date.now(),
              ) && (
                <ClientRequests key={`clients-${selected}`} org={selected} ko={language === "ko"} />
              )}
            {available && <SharePreview key={selected} org={selected} ko={language === "ko"} />}
          </>
        )}
        {ticket && (
          <output>
            {t("Enter on your phone", "폰에 입력하세요")} <strong>{ticket.code}</strong>
          </output>
        )}
        <Button variant="ghost" disabled={busy} onClick={() => run({ kind: "status" })}>
          {t("Refresh devices", "기기 새로고침")}
        </Button>
        <ul>
          {snapshot?.devices
            .filter((d) => directory?.organizations.some((o) => o.id === d.organization))
            .map((device) => (
              <li key={device.id}>
                <strong>{device.name}</strong> ·{" "}
                {directory?.organizations.find((o) => o.id === device.organization)?.name ??
                  device.organization}{" "}
                · {device.writable ? t("Can act", "실행 허용") : t("Read only", "조회 전용")}
                {device.expires * 1000 <= Date.now() && ` · ${t("Expired", "만료")}`}
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => run({ kind: "revoke", id: device.id })}
                >
                  {t("Revoke access", "연결 해제")}
                </Button>
              </li>
            ))}
        </ul>
      </CardContent>
    </Card>
  );
}
