import { CopyButton } from "@/components/copy-button";
import { ErrorLine } from "@/components/ui/error-line";
import { errorMessage, optionalRead } from "@/lib/error-text";
import { formatDate } from "@/lib/format";
import { TAGS, tagLabel } from "@/lib/orgs";
import { useAction } from "@/lib/use-action";
import { useVisibleInterval } from "@/lib/use-event";
import { type Project, type Workspace, call, nativeWorkspace } from "@/lib/workspace";
import { Eye, EyeOff, Link2, RefreshCw, Smartphone } from "lucide-react";
import { useEffect, useState } from "react";
import { RemoteQrCode } from "./remote-qr-code";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import "./remote.css";
type PairCode = { id: string; code: string; expires: number };
type Status = {
  pendingCodeId: string | null;
  enabled: boolean;
  restoreOnLaunch: boolean;
  listening: boolean;
  url: string | null;
  localUrl: string;
  error: string | null;
  devices: {
    id: string;
    name: string;
    projects: string[];
    organizations?: string[];
    execute: boolean;
    expires: number;
    expired: boolean;
  }[];
};
const organizationName = (id: string) => tagLabel(id);
type RemoteDevice = Status["devices"][number];

function toggleOrganization(selected: string[], id: string, on: boolean) {
  if (!on) return selected.filter((item) => item !== id);
  return selected.includes(id) ? selected : [...selected, id];
}

function pairingHelp(status: Status | null, hasSelection: boolean) {
  if (!nativeWorkspace) return "코드는 설치된 Mac 앱에서 만들 수 있어요.";
  if (!status) return "원격 연결 상태 확인 중…";
  if (!status.enabled) return "먼저 원격 연결을 켜 주세요.";
  if (!hasSelection) return "위에서 공유할 조직을 선택하면 코드를 만들 수 있어요.";
  return "코드는 5분 동안 한 번만 사용할 수 있어요.";
}

function restoreHelp(status: Status | null) {
  if (status?.restoreOnLaunch) return "앱을 다시 열면 같은 주소로 원격 연결을 다시 켜요.";
  if (status?.enabled) return "앱을 다시 열면 원격 연결이 꺼진 채로 시작해요.";
  return "원격 연결을 켜면 자동 시작도 함께 켜져요.";
}

function devicePermission(device: RemoteDevice) {
  if (device.expired) return "만료됨";
  return device.execute ? "실행 허용" : "조회 전용";
}

function deviceScope(device: RemoteDevice, projects: Project[]) {
  if (device.organizations?.length)
    return `${device.organizations.map(organizationName).join(", ")} · 조직 전체`;
  const names = device.projects.map(
    (id) => projects.find((p) => p.id === id)?.name || "제거된 프로젝트",
  );
  return `${names.join(", ")} · 개별 프로젝트`;
}
export function RemoteSettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [execute, setExecute] = useState(false);
  const [code, setCode] = useState<PairCode | null>(null);
  const [codeVisible, setCodeVisible] = useState(true);
  const [copied, setCopied] = useState(false);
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
  return (
    <section className="remote-settings">
      <div className="inbox-heading">
        <div>
          <h2>
            <Smartphone size={21} /> 다른 기기·에이전트 연결
          </h2>
          <p>
            휴대폰이나 에이전트에서 이 Mac의 티투이에 연결해요. 사용할 때마다 연결이 30일 연장돼요.
          </p>
        </div>
        <Button
          variant={status?.enabled ? "outline" : "default"}
          disabled={busy || !nativeWorkspace}
          onClick={() =>
            void act(async () => {
              await call("remote_enable", { enabled: !status?.enabled });
              setCode(null);
            })
          }
        >
          {status?.enabled ? "원격 연결 끄기" : "원격 연결 켜기"}
        </Button>
      </div>
      {!nativeWorkspace && <p>설치한 T2E Mac 앱에서 연결을 설정해 주세요.</p>}
      {(error || status?.error) && (
        <ErrorLine>
          {error || errorMessage(status?.error, "원격 연결 상태를 확인하지 못했어요.")}
        </ErrorLine>
      )}
      <p>
        Mac이 켜져 있고 T2E와 Tailscale이 연결된 동안 사용할 수 있어요. 휴대폰도 같은 Tailscale
        계정에 연결해 주세요.
      </p>
      <div className="tool-controls">
        <Button
          variant="outline"
          disabled={busy || !status?.enabled}
          onClick={() => void act(() => check(true))}
        >
          <Link2 size={16} />
          Tailscale 연결
        </Button>
        {!isConnected && (
          <Button
            variant="outline"
            disabled={busy || !nativeWorkspace}
            onClick={() => void act(() => check(false))}
          >
            <RefreshCw size={16} />
            연결 확인
          </Button>
        )}
      </div>
      {connection && <output>{connection}</output>}
      <div className="remote-access">
        <Checkbox
          checked={status?.restoreOnLaunch === true}
          disabled={busy || !nativeWorkspace || !(status?.enabled || status?.restoreOnLaunch)}
          onChange={(on) => void act(() => call("remote_restore", { enabled: on }))}
        >
          <span>앱을 열 때 원격 연결 자동 시작</span>
        </Checkbox>
        <p>{restoreHelp(status)}</p>
      </div>
      {status?.url && (
        <p className="remote-address">
          <a href={status.url} target="_blank" rel="noreferrer">
            {status.url}
          </a>
        </p>
      )}
      <details>
        <summary>이 Mac에서 연결 화면 확인</summary>
        <p>{status?.listening ? "원격 서버 실행 중" : "원격 서버 확인 필요"}</p>
        {status?.localUrl && (
          <a href={status.localUrl} target="_blank" rel="noreferrer">
            {status.localUrl}
          </a>
        )}
      </details>
      <div className="remote-pair">
        <div>
          <h3>새 연결 만들기</h3>
          <p>
            공유할 조직과 권한을 선택한 뒤, 연결할 기기나 원격 클라이언트에 코드를 입력해 주세요.
          </p>
        </div>
        <fieldset className="remote-scope">
          <legend>공유할 조직</legend>
          <p className="muted">연결 코드 하나로 고른 조직들을 함께 공유해요.</p>
          <div className="remote-organizations">
            {organizations.map((org) => (
              <Checkbox
                key={org.id}
                className={selected.includes(org.id) ? "selected" : ""}
                checked={selected.includes(org.id)}
                onChange={(on) => setSelected((current) => toggleOrganization(current, org.id, on))}
              >
                <span>{org.name}</span>
              </Checkbox>
            ))}
          </div>
          <p>
            선택한 조직의 오늘 대화·프로젝트·메모리·알림을 함께 공유해요. 이후 추가하는 프로젝트도
            포함돼요.
          </p>
        </fieldset>
        <div className="remote-access">
          <Checkbox
            className="remote-permission"
            checked={execute}
            onChange={(on) => setExecute(on)}
          >
            <span>작업 실행도 허용</span>
          </Checkbox>
          <p>
            {execute
              ? "연결한 기기에서 작업을 요청하고, 승인하거나 수정할 수 있어요."
              : "현재는 조회만 할 수 있어요. 작업을 요청하려면 실행을 허용해 주세요."}
          </p>
          <details>
            <summary>실행 권한 안내</summary>
            <p>
              작업은 이 Mac의 Claude Code·Codex 권한으로 실행돼요. 조직 선택은 티투이에 표시할
              정보의 범위이며, 실행기의 파일 접근 범위를 제한하지는 않아요.
            </p>
          </details>
        </div>
        <div className="remote-pair-actions">
          <Button
            aria-describedby="remote-code-help"
            disabled={!canCreateCode}
            onClick={() => void createCode()}
          >
            {code ? "새 코드 발급" : "코드 발급"}
          </Button>
          {code && (
            <Button
              type="button"
              variant="outline"
              onClick={() => setCodeVisible((visible) => !visible)}
            >
              {codeVisible ? <EyeOff size={15} /> : <Eye size={15} />}
              {codeVisible ? "코드 숨기기" : "코드 보기"}
            </Button>
          )}
          <span id="remote-code-help" aria-live="polite">
            {pairingHelp(status, hasSelection)}
          </span>
        </div>
        {code && codeVisible && (
          <div className={`pair-code${remaining === 0 ? " expired" : ""}`}>
            {remaining > 0 ? (
              <>
                {status?.url && (
                  <RemoteQrCode
                    value={`${status.url}/remote#code=${code.code}`}
                    size={160}
                    title="휴대폰 연결 QR 코드"
                  />
                )}
                <div className="pair-digits">
                  <strong>
                    {code.code.slice(0, 4)} {code.code.slice(4)}
                  </strong>
                  <CopyButton
                    variant="outline"
                    text={code.code}
                    onCopied={() => setCopied(true)}
                    onFailure={() => setError("복사하지 못했어요. 숫자를 직접 입력해 주세요.")}
                  >
                    {copied ? "복사 완료" : "코드 복사"}
                  </CopyButton>
                  <span className="pair-countdown" role="timer" aria-label="연결 코드 남은 시간">
                    남은 시간{" "}
                    <b>
                      {String(Math.floor(remaining / 60)).padStart(2, "0")}:
                      {String(remaining % 60).padStart(2, "0")}
                    </b>
                  </span>
                </div>
                <p>
                  휴대폰으로 QR을 스캔하거나 연결 코드를 입력해 주세요. 재발급하면 이전 코드는
                  사용할 수 없어요.
                </p>
              </>
            ) : (
              <output>코드가 만료됐어요. 위에서 새 코드를 발급해 주세요.</output>
            )}
          </div>
        )}
      </div>
      <h3>연결된 기기</h3>
      {!status?.devices.length && <p>연결된 기기가 없어요.</p>}
      {status?.devices.map((d) => (
        <article className="tool-card" key={d.id}>
          <strong>{d.name}</strong>
          <p>
            {devicePermission(d)} · {formatDate(d.expires * 1000)}까지 · 사용 시 30일 자동 연장
          </p>
          <p>{deviceScope(d, projects)}</p>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void act(() => call("remote_revoke", { id: d.id }))}
          >
            기기 연결 해제
          </Button>
        </article>
      ))}
    </section>
  );
}
