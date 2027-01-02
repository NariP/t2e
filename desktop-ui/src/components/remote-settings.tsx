import { CopyButton } from "@/components/copy-button";
import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { errorMessage, optionalRead } from "@/lib/error-text";
import type { PairingCode } from "@/lib/ipc.generated";
import { TAGS, tagLabel } from "@/lib/orgs";
import { useAction } from "@/lib/use-action";
import { useVisibleInterval } from "@/lib/use-event";
import { type Project, call, nativeWorkspace } from "@/lib/workspace";
import { Check, Copy, Link2, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { RemoteDevices } from "./remote-devices";
import { RemoteExternalCard } from "./remote-external-card";
import { RemoteQrCode } from "./remote-qr-code";
import {
  type RemoteStatus as Status,
  pairingHelp,
  remoteExecuteHelp,
  remoteToggleLabel,
  restoreHelp,
  restoreLabel,
  toggleOrganization,
} from "./remote-settings-policy";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Switch } from "./ui/switch";
import "./remote.css";
const failedRemote = {
  en: "Could not change remote access settings.",
  ko: "원격 연결 설정을 바꾸지 못했어요.",
};
export function RemoteSettings() {
  const t = useText();
  const [status, setStatus] = useState<Status | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [execute, setExecute] = useState(false);
  const [code, setCode] = useState<PairingCode | null>(null);
  const [codeVisible, setCodeVisible] = useState(true);
  const [copied, setCopied] = useState(false);
  const [urlCopied, setUrlCopied] = useState(false);
  const { busy, error, run: perform, setError } = useAction("");
  const [connection, setConnection] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const organizations = TAGS.map((id) => ({ id, name: tagLabel(id) }));
  async function refresh() {
    if (!nativeWorkspace) return;
    await Promise.all([call("remote_status"), call("workspace_state")]).then(([s, w]) => {
      setStatus(s);
      setProjects(w.projects);
    });
  }
  useVisibleInterval(
    () => void refresh().catch((e) => setError(errorMessage(e, failedRemote))),
    10000,
  );
  const remaining = code ? Math.max(0, Math.ceil((code.expires * 1000 - now) / 1000)) : 0;
  useEffect(() => {
    if (!code) return;
    let mounted = true;
    let checking = false;
    const tick = async () => {
      setNow(Date.now());
      if (checking) return;
      checking = true;
      await optionalRead(async () => {
        const next = await call("remote_status");
        if (mounted) {
          setStatus(next);
          if (next.pendingCodeId !== code.id)
            setCode((current) => (current?.id === code.id ? null : current));
        }
      });
      checking = false;
    };
    const timer = setInterval(() => void tick(), 1000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, [code]);
  async function act(fn: () => Promise<unknown>) {
    await perform(
      async () => {
        await fn();
        await refresh();
      },
      (e) => errorMessage(e, failedRemote),
    );
  }
  async function createCode() {
    await act(async () => {
      const next = await call("remote_code", { organizations: selected, execute });
      setNow(Date.now());
      setCopied(false);
      setCodeVisible(true);
      setCode(next);
    });
  }
  async function check(connect: boolean) {
    const result = await call("remote_tailscale", { connect });
    setConnection(
      result.connected
        ? t("Tailscale connection confirmed", "Tailscale 연결 확인됨")
        : t(
            "Tailscale is on. Press Connect to connect the remote address.",
            "Tailscale은 켜져 있어요. 연결 버튼을 눌러 원격 주소를 연결해 주세요.",
          ),
    );
  }
  const isConnected = Boolean(status?.enabled && status?.listening && status?.url);
  const hasSelection = selected.length > 0;
  const canCreateCode = !busy && (status?.enabled || status?.externalEnabled) && hasSelection;
  const toggleLabel = remoteToggleLabel(t, Boolean(status?.enabled));
  const autoStartLabel = restoreLabel(t);
  return (
    <div className="remote-settings flex flex-col gap-9">
      <section className="settings-section">
        <div className="settings-group-head">
          <div className="settings-head-group">
            <h3>{t("Remote access status", "원격 접속 상태")}</h3>
            <p className="settings-hint">
              {t(
                "Connect from a phone or another device while the Mac is on and Tailscale is connected. Each use extends access by 30 days.",
                "Mac이 켜져 있고 Tailscale이 연결된 동안 휴대폰이나 외부 기기에서 접속합니다. 사용할 때마다 30일 연장됩니다.",
              )}
            </p>
          </div>
          {isConnected && (
            <span className="settings-pill is-ok">
              {t("Connected · Tailscale", "연결됨 · Tailscale")}
            </span>
          )}
        </div>
        {!nativeWorkspace && (
          <p className="settings-hint">
            {t(
              "Set up the connection in the installed T2E Mac app.",
              "설치한 T2E Mac 앱에서 연결을 설정해 주세요.",
            )}
          </p>
        )}
        {(error || status?.error) && (
          <ErrorLine>
            {error ||
              errorMessage(status?.error, {
                en: "Could not check remote access.",
                ko: "원격 연결 상태를 확인하지 못했어요.",
              })}
          </ErrorLine>
        )}
        <div className="settings-card">
          <div className="settings-row">
            <div className="settings-label">
              <span>{t("Turn on remote access", "원격 연결 활성화")}</span>
              <small className="remote-address inline-flex items-center gap-1.5">
                {status?.url ? (
                  <>
                    <a href={status.url} target="_blank" rel="noreferrer">
                      {status.url}
                    </a>
                    <CopyButton
                      variant="ghost"
                      size="icon-xs"
                      text={status.url}
                      aria-label={t("Copy remote address", "원격 주소 복사")}
                      title={t("Copy remote address", "원격 주소 복사")}
                      onCopied={() => setUrlCopied(true)}
                      onFailure={() => setError(t("Could not copy.", "복사하지 못했어요."))}
                    >
                      {urlCopied ? <Check /> : <Copy />}
                    </CopyButton>
                  </>
                ) : (
                  t(
                    "Connect to T2E on this Mac from a phone or an agent.",
                    "휴대폰이나 에이전트에서 이 Mac의 티투이에 연결해요.",
                  )
                )}
              </small>
            </div>
            <Switch
              label={toggleLabel}
              checked={Boolean(status?.enabled)}
              disabled={busy || !nativeWorkspace}
              onChange={(enabled) =>
                void act(async () => {
                  await call("remote_enable", { enabled });
                  if (!status?.externalEnabled) setCode(null);
                })
              }
            />
          </div>
          {status?.enabled && !isConnected && (
            <div className="settings-row">
              <div className="settings-label">
                <span>{t("Tailscale route", "Tailscale 라우트")}</span>
                <small>
                  {connection ||
                    t(
                      "Connect the phone to the same Tailscale account too.",
                      "휴대폰도 같은 Tailscale 계정에 연결해 주세요.",
                    )}
                </small>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || !status?.enabled}
                  onClick={() => void act(() => check(true))}
                >
                  <Link2 size={14} />
                  {t("Connect Tailscale", "Tailscale 연결")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || !nativeWorkspace}
                  onClick={() => void act(() => check(false))}
                >
                  <RefreshCw size={14} />
                  {t("Check connection", "연결 확인")}
                </Button>
              </div>
            </div>
          )}
          <div className="settings-row">
            <div className="settings-label">
              <span>{autoStartLabel}</span>
              <small>{restoreHelp(t, status)}</small>
            </div>
            <Switch
              label={autoStartLabel}
              checked={status?.restoreOnLaunch === true}
              disabled={busy || !nativeWorkspace || !(status?.enabled || status?.restoreOnLaunch)}
              onChange={(on) => void act(() => call("remote_restore", { enabled: on }))}
            />
          </div>
        </div>
      </section>
      <RemoteExternalCard status={status} busy={busy} act={act} />
      <section className="settings-section">
        <div className="settings-group-head">
          <div className="settings-head-group">
            <h3>{t("Make a code for a new device", "새 기기 연결 코드 만들기")}</h3>
            <p className="settings-hint">
              {t(
                "Choose what to share and the permission, then get a one-time code that works for 5 minutes.",
                "공유 범위와 권한을 고른 뒤 5분 유효 1회용 코드를 발급합니다.",
              )}
            </p>
          </div>
        </div>
        <div className="settings-card">
          <div className="settings-row">
            <div className="settings-label">
              <span>{t("Organizations to share", "공유할 조직")}</span>
              <small>
                {t(
                  "Chats, projects and notifications of the chosen organizations are shared too.",
                  "선택한 조직의 대화·프로젝트·알림이 함께 공유됩니다.",
                )}
              </small>
            </div>
            <div className="remote-organizations m-0">
              {organizations.map((org) => (
                <Checkbox
                  key={org.id}
                  className={selected.includes(org.id) ? "settings-chip selected" : "settings-chip"}
                  checked={selected.includes(org.id)}
                  onChange={(on) =>
                    setSelected((current) => toggleOrganization(current, org.id, on))
                  }
                >
                  <span>● {org.name}</span>
                </Checkbox>
              ))}
            </div>
          </div>
          <div className="settings-row">
            <div className="settings-label">
              <span>{t("Allow running tasks", "작업 실행 허용")}</span>
              <small>{remoteExecuteHelp(t, execute)}</small>
            </div>
            <Switch
              label={t("Also allow running tasks", "작업 실행도 허용")}
              checked={execute}
              onChange={(on) => setExecute(on)}
            />
          </div>
          <div className="settings-row">
            <div className="settings-label">
              <span>{t("One-time pairing code", "1회용 페어링 코드")}</span>
              <small id="remote-code-help" aria-live="polite">
                {pairingHelp(t, status, hasSelection, nativeWorkspace)}
              </small>
            </div>
            <div className="remote-pair-actions p-0">
              <Button
                size="sm"
                variant={code ? "outline" : "default"}
                aria-describedby="remote-code-help"
                disabled={!canCreateCode}
                onClick={() => void createCode()}
              >
                {code ? t("Get a new code", "새 코드 발급") : t("Get a code", "코드 발급")}
              </Button>
              {code && (
                <Button
                  type="button"
                  size="sm"
                  variant={codeVisible ? "outline" : "default"}
                  onClick={() => setCodeVisible((visible) => !visible)}
                >
                  {codeVisible ? t("Hide code", "코드 숨기기") : t("Show code", "코드 보기")}
                </Button>
              )}
            </div>
          </div>
          {code && codeVisible && (
            <div className={`pair-code border-t border-border${remaining === 0 ? " expired" : ""}`}>
              {remaining > 0 ? (
                <>
                  {status?.url && (
                    <RemoteQrCode
                      value={`${status.url}/remote#code=${code.code}`}
                      size={88}
                      title={t("QR code to connect a phone", "휴대폰 연결 QR 코드")}
                    />
                  )}
                  <div className="pair-digits">
                    <div className="inline-flex items-center gap-1.5">
                      <strong>
                        {code.code.slice(0, 4)} {code.code.slice(4)}
                      </strong>
                      <CopyButton
                        variant="ghost"
                        size="icon-sm"
                        text={code.code}
                        aria-label={t("Copy code", "코드 복사")}
                        title={t("Copy code", "코드 복사")}
                        onCopied={() => setCopied(true)}
                        onFailure={() =>
                          setError(
                            t(
                              "Could not copy. Type the numbers yourself.",
                              "복사하지 못했어요. 숫자를 직접 입력해 주세요.",
                            ),
                          )
                        }
                      >
                        {copied ? <Check /> : <Copy />}
                      </CopyButton>
                    </div>
                    <span
                      className="pair-countdown"
                      role="timer"
                      aria-label={t("Time left on the code", "연결 코드 남은 시간")}
                    >
                      {t("Time left", "남은 시간")}{" "}
                      <b>
                        {String(Math.floor(remaining / 60)).padStart(2, "0")}:
                        {String(remaining % 60).padStart(2, "0")}
                      </b>
                      {" · "}
                      {selected
                        .map((id) => organizations.find((o) => o.id === id)?.name ?? id)
                        .join(", ")}
                      {" · "}
                      {execute ? t("Can run", "실행 허용") : t("View only", "조회 전용")}
                    </span>
                  </div>
                </>
              ) : (
                <output>
                  {t(
                    "The code expired. Get a new code above.",
                    "코드가 만료됐어요. 위에서 새 코드를 발급해 주세요.",
                  )}
                </output>
              )}
            </div>
          )}
        </div>
      </section>
      <RemoteDevices
        devices={status?.devices ?? []}
        projects={projects}
        busy={busy}
        onRevoke={(id) => void act(() => call("remote_revoke", { id }))}
      />
    </div>
  );
}
