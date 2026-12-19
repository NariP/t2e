import { CopyButton } from "@/components/copy-button";
import { ErrorLine } from "@/components/ui/error-line";
import { errorMessage, optionalRead } from "@/lib/error-text";
import { TAGS, tagLabel } from "@/lib/orgs";
import { useAction } from "@/lib/use-action";
import { useVisibleInterval } from "@/lib/use-event";
import { type Project, type Workspace, call, nativeWorkspace } from "@/lib/workspace";
import { Check, Copy, Link2, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { RemoteQrCode } from "./remote-qr-code";
import {
  type RemoteStatus as Status,
  pairingHelp,
  pairingMetaText,
  restoreHelp,
  toggleOrganization,
} from "./remote-settings-policy";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Switch } from "./ui/switch";
import "./remote.css";
type PairCode = { id: string; code: string; expires: number };
export function RemoteSettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [execute, setExecute] = useState(false);
  const [code, setCode] = useState<PairCode | null>(null);
  const [codeVisible, setCodeVisible] = useState(true);
  const [copied, setCopied] = useState(false);
  const [urlCopied, setUrlCopied] = useState(false);
  const { busy, error, run: perform, setError } = useAction("");
  const [connection, setConnection] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const organizations = TAGS.map((id) => ({ id, name: tagLabel(id) }));
  async function refresh() {
    if (!nativeWorkspace) return;
    await Promise.all([call<Status>("remote_status"), call<Workspace>("workspace_state")]).then(
      ([s, w]) => {
        setStatus(s);
        setProjects(w.projects);
      },
    );
  }
  useVisibleInterval(
    () =>
      void refresh().catch((e) => setError(errorMessage(e, "원격 연결 설정을 바꾸지 못했어요."))),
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
        const next = await call<Status>("remote_status");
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
      (e) => errorMessage(e, "원격 연결 설정을 바꾸지 못했어요."),
    );
  }
  async function createCode() {
    await act(async () => {
      const next = await call<PairCode>("remote_code", { organizations: selected, execute });
      setNow(Date.now());
      setCopied(false);
      setCodeVisible(true);
      setCode(next);
    });
  }
  async function check(connect: boolean) {
    const result = await call<{ connected: boolean }>("remote_tailscale", { connect });
    setConnection(
      result.connected
        ? "Tailscale 연결 확인됨"
        : "Tailscale은 켜져 있어요. 연결 버튼을 눌러 원격 주소를 연결해 주세요.",
    );
  }
  const isConnected = Boolean(status?.enabled && status?.listening && status?.url);
  const hasSelection = selected.length > 0;
  const canCreateCode = !busy && status?.enabled && hasSelection;
  const toggleLabel = status?.enabled ? "원격 연결 끄기" : "원격 연결 켜기";
  const executeHelp = execute
    ? "연결한 기기에서 작업을 요청하고, 승인하거나 수정할 수 있어요."
    : "끄면 조회 전용, 켜면 원격에서 작업 요청과 승인이 가능합니다.";
  return (
    <div className="remote-settings flex flex-col gap-9">
      <section className="settings-section">
        <div className="settings-group-head">
          <div className="settings-head-group">
            <h3>원격 접속 상태</h3>
            <p className="settings-hint">
              Mac이 켜져 있고 Tailscale이 연결된 동안 휴대폰이나 외부 기기에서 접속합니다. 사용할
              때마다 30일 연장됩니다.
            </p>
          </div>
          {isConnected && <span className="settings-pill is-ok">연결됨 · Tailscale</span>}
        </div>
        {!nativeWorkspace && (
          <p className="settings-hint">설치한 T2E Mac 앱에서 연결을 설정해 주세요.</p>
        )}
        {(error || status?.error) && (
          <ErrorLine>
            {error || errorMessage(status?.error, "원격 연결 상태를 확인하지 못했어요.")}
          </ErrorLine>
        )}
        <div className="settings-card">
          <div className="settings-row">
            <div className="settings-label">
              <span>원격 연결 활성화</span>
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
                      aria-label="원격 주소 복사"
                      title="원격 주소 복사"
                      onCopied={() => setUrlCopied(true)}
                      onFailure={() => setError("복사하지 못했어요.")}
                    >
                      {urlCopied ? <Check /> : <Copy />}
                    </CopyButton>
                  </>
                ) : (
                  "휴대폰이나 에이전트에서 이 Mac의 티투이에 연결해요."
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
                  setCode(null);
                })
              }
            />
          </div>
          {status?.enabled && !isConnected && (
            <div className="settings-row">
              <div className="settings-label">
                <span>Tailscale 라우트</span>
                <small>{connection || "휴대폰도 같은 Tailscale 계정에 연결해 주세요."}</small>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || !status?.enabled}
                  onClick={() => void act(() => check(true))}
                >
                  <Link2 size={14} />
                  Tailscale 연결
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy || !nativeWorkspace}
                  onClick={() => void act(() => check(false))}
                >
                  <RefreshCw size={14} />
                  연결 확인
                </Button>
              </div>
            </div>
          )}
          <div className="settings-row">
            <div className="settings-label">
              <span>앱을 열 때 원격 연결 자동 시작</span>
              <small>{restoreHelp(status)}</small>
            </div>
            <Switch
              label="앱을 열 때 원격 연결 자동 시작"
              checked={status?.restoreOnLaunch === true}
              disabled={busy || !nativeWorkspace || !(status?.enabled || status?.restoreOnLaunch)}
              onChange={(on) => void act(() => call("remote_restore", { enabled: on }))}
            />
          </div>
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-group-head">
          <div className="settings-head-group">
            <h3>새 기기 연결 코드 만들기</h3>
            <p className="settings-hint">
              공유 범위와 권한을 고른 뒤 5분 유효 1회용 코드를 발급합니다.
            </p>
          </div>
        </div>
        <div className="settings-card">
          <div className="settings-row">
            <div className="settings-label">
              <span>공유할 조직</span>
              <small>선택한 조직의 대화·프로젝트·알림이 함께 공유됩니다.</small>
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
              <span>작업 실행 허용</span>
              <small>{executeHelp}</small>
            </div>
            <Switch label="작업 실행도 허용" checked={execute} onChange={(on) => setExecute(on)} />
          </div>
          <div className="settings-row">
            <div className="settings-label">
              <span>1회용 페어링 코드</span>
              <small id="remote-code-help" aria-live="polite">
                {pairingHelp(status, hasSelection, nativeWorkspace)}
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
                {code ? "새 코드 발급" : "코드 발급"}
              </Button>
              {code && (
                <Button
                  type="button"
                  size="sm"
                  variant={codeVisible ? "outline" : "default"}
                  onClick={() => setCodeVisible((visible) => !visible)}
                >
                  {codeVisible ? "코드 숨기기" : "코드 보기"}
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
                      title="휴대폰 연결 QR 코드"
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
                        aria-label="코드 복사"
                        title="코드 복사"
                        onCopied={() => setCopied(true)}
                        onFailure={() => setError("복사하지 못했어요. 숫자를 직접 입력해 주세요.")}
                      >
                        {copied ? <Check /> : <Copy />}
                      </CopyButton>
                    </div>
                    <span className="pair-countdown" role="timer" aria-label="연결 코드 남은 시간">
                      남은 시간{" "}
                      <b>
                        {String(Math.floor(remaining / 60)).padStart(2, "0")}:
                        {String(remaining % 60).padStart(2, "0")}
                      </b>
                      {" · "}
                      {selected
                        .map((id) => organizations.find((o) => o.id === id)?.name ?? id)
                        .join(", ")}
                      {" · "}
                      {execute ? "실행 허용" : "조회 전용"}
                    </span>
                  </div>
                </>
              ) : (
                <output>코드가 만료됐어요. 위에서 새 코드를 발급해 주세요.</output>
              )}
            </div>
          )}
        </div>
      </section>

      <section className="settings-section">
        <div className="settings-group-head">
          <div className="settings-head-group">
            <h3>연결된 기기</h3>
          </div>
        </div>
        <div className="settings-card">
          {!status?.devices.length ? (
            <div className="settings-row">
              <p className="settings-hint">연결된 기기가 없어요.</p>
            </div>
          ) : (
            status.devices.map((d) => (
              <div className="settings-row" key={d.id}>
                <div className="settings-label">
                  <span>{d.name}</span>
                  <small>{pairingMetaText(d, projects)}</small>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void act(() => call("remote_revoke", { id: d.id }))}
                >
                  연결 해제
                </Button>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
