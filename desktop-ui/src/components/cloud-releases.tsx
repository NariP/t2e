import { attempt } from "@/lib/attempt";
import { type DeploymentContext, scopeDeployments } from "@/lib/deployment-scope";
import { errorMessage } from "@/lib/error-text";
import { OrganizationName } from "@/lib/orgs";
import { useDeploymentRefresh } from "@/lib/use-deployment-refresh";
import { useNow } from "@/lib/use-now";
import { call } from "@/lib/workspace";
import { RefreshCw, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { StatusBadge, type StatusTone } from "./ui/status-badge";
import "./cloud-build-approvals.css";
import "./cloud-releases.css";
import { withKeys } from "@/lib/keys";
type Row = {
  id: string;
  name: string;
  state: string;
  target?: string;
  branch?: string;
  commit?: string;
  stages?: { id: string; name: string }[];
};
export type ReleaseQueue = {
  kind: "cloud-releases";
  org: string;
  account: { id: string; label: string; service: string };
  rows: Row[];
  pipelines: Row[];
  authentication: string;
  limited: boolean;
  checkedAt: string;
};
type Action =
  | { action: "vercel_redeploy"; deployment: string; production: boolean; latest: boolean }
  | { action: "vercel_promote"; deployment: string }
  | { action: "oracle_run"; pipeline: string }
  | {
      action: "oracle_approve";
      deployment: string;
      stage: string;
      approve: boolean;
      reason: string;
    };
type Summary = {
  operation: string;
  sourceMode?: string;
  reason?: string;
  environment?: string;
  rebuild?: boolean;
  note?: string;
  deployment?: Row;
  pipeline?: Row;
  stage?: string;
  stages?: { name: string; type: string }[];
};
type Prepared = {
  ticket: string;
  expiresAt: number;
  org: string;
  account: { label: string };
  summary: Summary;
};
type Outcome = {
  accepted: boolean;
  message: string;
  error?: string;
  result?: Row;
  auditSaved: boolean;
};
const releaseStates: Record<string, { label: string; tone: StatusTone }> = {
  READY: { label: "준비됨", tone: "success" },
  ERROR: { label: "실패", tone: "error" },
  CANCELED: { label: "취소됨", tone: "neutral" },
  BUILDING: { label: "빌드 중", tone: "info" },
  QUEUED: { label: "대기 중", tone: "info" },
  INITIALIZING: { label: "준비 중", tone: "info" },
  ACTIVE: { label: "활성", tone: "success" },
  IN_PROGRESS: { label: "진행 중", tone: "info" },
  SUCCEEDED: { label: "성공", tone: "success" },
  FAILED: { label: "실패", tone: "error" },
  ACCEPTED: { label: "접수됨", tone: "info" },
};
const confirmationLabels: Record<string, string> = {
  "운영 반영 승인": "확인하고 적용",
  "배포 승인": "확인하고 승인",
  "배포 거절": "확인하고 거절",
};

function State({ value }: { value: string }) {
  const state = releaseStates[value];
  return <StatusBadge tone={state?.tone ?? "neutral"}>{state?.label ?? value}</StatusBadge>;
}

export function CloudReleases({
  org,
  accountId,
  service,
  canExecute = true,
  context,
}: {
  org: string;
  accountId: string;
  service: string;
  canExecute?: boolean;
  context?: DeploymentContext;
}) {
  const [queue, setQueue] = useState<ReleaseQueue | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [reason, setReason] = useState("");
  const [latest, setLatest] = useState(false);
  const contextRef = useRef(context);
  useLayoutEffect(() => {
    contextRef.current = context;
  });
  const version = useRef(0);
  const working = useRef(false);
  const [watchUntil, setWatchUntil] = useState(0);
  const fetchQueue = useCallback(async () => {
    const gen = version.current;
    await attempt(
      async () => {
        const v = await call<ReleaseQueue>("cloud_release_list", {
          org,
          accountId,
          deploymentId: null,
        });
        if (gen === version.current) {
          const filter = (rows: Row[]) =>
            scopeDeployments(
              [{ account: v.account, target: "", rows: rows.map((r) => ({ ...r, url: "" })) }],
              contextRef.current,
            )[0]?.rows || [];
          setQueue({ ...v, rows: filter(v.rows), pipelines: filter(v.pipelines) });
        }
      },
      (e) => {
        if (gen === version.current) {
          setError(errorMessage(e, "릴리스 작업을 마치지 못했어요."));
          setQueue(null);
        }
      },
      () => {
        if (gen === version.current) setBusy(false);
      },
    );
  }, [org, accountId]);
  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    await fetchQueue();
  }, [fetchQueue]);
  const [shown, setShown] = useState({ org, accountId });
  if (shown.org !== org || shown.accountId !== accountId) {
    setShown({ org, accountId });
    setQueue(null);
    setPrepared(null);
    setOutcome(null);
    setWatchUntil(0);
    setBusy(true);
    setError("");
  }
  useEffect(() => {
    const counter = version;
    counter.current++;
    void fetchQueue();
    return () => {
      counter.current++;
    };
  }, [fetchQueue]);
  useEffect(() => {
    if (!watchUntil) return;
    const timer = setTimeout(() => setWatchUntil(0), Math.max(0, watchUntil - Date.now()));
    return () => clearTimeout(timer);
  }, [watchUntil]);
  const clock = useNow(1000, !!prepared);
  const review = async (request: Action) => {
    if (!canExecute || working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    setOutcome(null);
    const gen = version.current;
    await attempt(
      async () => {
        const p = await call<Prepared>("cloud_release_prepare", { org, accountId, request });
        if (gen === version.current) setPrepared(p);
      },
      (e) => {
        if (gen === version.current) setError(errorMessage(e, "릴리스 정보를 불러오지 못했어요."));
      },
      () => {
        working.current = false;
        if (gen === version.current) setBusy(false);
      },
    );
  };
  const confirm = async () => {
    if (!canExecute || !prepared || working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    const gen = version.current;
    await attempt(
      async () => {
        const r = await call<Outcome>("cloud_release_commit", {
          org,
          accountId,
          ticket: prepared.ticket,
        });
        if (gen === version.current) {
          setPrepared(null);
          setOutcome(r);
          setWatchUntil(r.accepted ? Date.now() + 120000 : 0);
          await load();
        }
      },
      (e) => {
        if (gen === version.current) {
          setPrepared(null);
          setError(errorMessage(e, "릴리스 작업을 마치지 못했어요."));
        }
      },
      () => {
        working.current = false;
        if (gen === version.current) setBusy(false);
      },
    );
  };
  const detail = async (id: string) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    const gen = version.current;
    await attempt(
      async () => {
        const row = await call<Row>("cloud_release_list", { org, accountId, deploymentId: id });
        if (gen === version.current)
          setQueue((q) => (q ? { ...q, rows: q.rows.map((r) => (r.id === id ? row : r)) } : q));
      },
      (e) => {
        if (gen === version.current) setError(errorMessage(e, "릴리스 정보를 불러오지 못했어요."));
      },
      () => {
        working.current = false;
        if (gen === version.current) setBusy(false);
      },
    );
  };
  const released = outcome?.result;
  const trackedRelease = released ? queue?.rows.find((r) => r.id === released.id) : null;
  const awaitingRelease = !!outcome?.accepted && !trackedRelease && watchUntil > 0;
  useDeploymentRefresh(
    !busy &&
      !prepared &&
      !error &&
      !queue?.rows.some((r) => r.stages?.length) &&
      (awaitingRelease ||
        !!queue?.rows.some((r) =>
          ["IN_PROGRESS", "BUILDING", "QUEUED", "INITIALIZING", "ACCEPTED"].includes(r.state),
        )),
    load,
  );
  const remaining = prepared ? Math.max(0, Math.ceil((prepared.expiresAt - clock) / 1000)) : 0;
  const summary = prepared?.summary;
  const disabled = busy || !canExecute;
  return (
    <section
      className="build-approvals cloud-releases"
      aria-label={`${service === "oci" ? "Oracle" : "Vercel"} 배포 실행·승인`}
    >
      <header>
        <div>
          <h3>
            <ShieldCheck size={16} />
            배포 실행·승인
          </h3>
          <p>
            {queue?.account.label || (service === "oci" ? "Oracle DevOps" : "Vercel")} ·{" "}
            <OrganizationName id={org} />
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="배포 실행 목록 새로고침"
          disabled={busy}
          onClick={() => void load()}
        >
          <RefreshCw size={15} />
        </Button>
      </header>
      {!canExecute && (
        <p className="build-approval-note">
          조회 전용 연결이에요. 실행 권한이 있는 기기에서 승인할 수 있어요.
        </p>
      )}
      {service === "vercel" && (
        <p className="build-approval-note">선택한 버전을 다시 배포하거나 실제 서비스에 적용해요.</p>
      )}
      {service === "vercel" && (
        <Checkbox
          className="deployment-check"
          checked={latest}
          disabled={busy}
          onChange={(on) => setLatest(on)}
        >
          재배포 시 해당 브랜치의 최신 커밋 사용
        </Checkbox>
      )}
      {queue?.authentication === "security_token" && (
        <p className="build-approval-warning">
          Oracle 임시 로그인 연결이에요. 만료되면 Mac에서 2차 인증이 필요해요. API 서명 키 프로필을
          등록하면 반복 로그인을 줄일 수 있어요.
        </p>
      )}
      {error && (
        <p role="alert" className="build-approval-error">
          {error}
        </p>
      )}
      {busy && <output className="build-approval-note">확인 중…</output>}
      {outcome && (
        <output
          data-block="div"
          className={`build-approval-outcome ${outcome.accepted ? "confirmed" : "unconfirmed"}`}
        >
          <strong>{outcome.message}</strong>
          {outcome.result?.id && <span>요청 대상 {outcome.result.id}</span>}
          {outcome.error && <span>{outcome.error}</span>}
          {!outcome.auditSaved && (
            <span>결과 기록 저장 실패. 재전송하지 말고 콘솔을 확인해 주세요.</span>
          )}
        </output>
      )}
      {queue && (
        <>
          <p className="build-approval-note">
            {new Date(queue.checkedAt).toLocaleString("ko-KR")} 확인
            {queue.limited ? " · 일부 목록만 표시" : ""}
          </p>
          {service === "oci" && (
            <>
              <h4>배포 파이프라인</h4>
              <p className="build-approval-note">
                등록된 기본 인자와 아티팩트로 실행해요. VM 재시작이 아닌 Oracle DevOps 파이프라인
                배포입니다.
              </p>
              {!queue.pipelines.length && (
                <p className="build-approval-empty">
                  이 컴파트먼트에 배포 파이프라인이 없어요. 기존 GitHub Actions로 배포하는 서비스는
                  GitHub Actions에서 실행해 주세요.
                </p>
              )}
              {queue.pipelines.map((p) => (
                <article className="release-row" key={p.id}>
                  <div className="release-title">
                    <strong>{p.name || p.id}</strong>
                    <State value={p.state} />
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={disabled || p.state !== "ACTIVE"}
                    onClick={() => void review({ action: "oracle_run", pipeline: p.id })}
                  >
                    배포하기
                  </Button>
                </article>
              ))}
              <h4>최근 배포 · 승인 대기</h4>
              <label className="release-reason">
                승인·거절 사유
                <Input
                  value={reason}
                  maxLength={500}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="변경 내용 확인 완료"
                  disabled={busy}
                />
              </label>
            </>
          )}
          {!queue.rows.length && <p className="build-approval-empty">표시할 최근 배포가 없어요.</p>}
          {queue.rows.map((r) => (
            <article className="release-row" key={r.id}>
              <div className="release-title">
                <strong>{r.name || r.id}</strong>
                <State value={r.state} />
              </div>
              <p className="build-approval-note">
                {r.id}
                {r.target && ` · ${r.target}`}
                {r.branch && ` · ${r.branch}`}
                {r.commit && ` · ${r.commit.slice(0, 12)}`}
              </p>
              {service === "vercel" ? (
                <div className="build-approval-actions">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={disabled || !["READY", "ERROR", "CANCELED"].includes(r.state)}
                    onClick={() =>
                      void review({
                        action: "vercel_redeploy",
                        deployment: r.id,
                        production: false,
                        latest,
                      })
                    }
                  >
                    미리보기 재배포
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={disabled || !["READY", "ERROR", "CANCELED"].includes(r.state)}
                    onClick={() =>
                      void review({
                        action: "vercel_redeploy",
                        deployment: r.id,
                        production: true,
                        latest,
                      })
                    }
                  >
                    서비스 재배포
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={disabled || r.state !== "READY"}
                    onClick={() => void review({ action: "vercel_promote", deployment: r.id })}
                  >
                    서비스에 적용
                  </Button>
                </div>
              ) : (
                <>
                  {r.state === "IN_PROGRESS" && (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void detail(r.id)}
                    >
                      승인 단계 확인
                    </Button>
                  )}
                  {r.stages?.map((stage) => (
                    <div key={stage.id} className="release-stage">
                      <strong>{stage.name || stage.id}</strong>
                      <StatusBadge tone="warning">승인 대기</StatusBadge>
                      <div className="build-approval-actions">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={disabled || !reason.trim()}
                          onClick={() =>
                            void review({
                              action: "oracle_approve",
                              deployment: r.id,
                              stage: stage.id,
                              approve: false,
                              reason,
                            })
                          }
                        >
                          거절
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={disabled || !reason.trim()}
                          onClick={() =>
                            void review({
                              action: "oracle_approve",
                              deployment: r.id,
                              stage: stage.id,
                              approve: true,
                              reason,
                            })
                          }
                        >
                          승인
                        </Button>
                      </div>
                    </div>
                  ))}
                  {r.stages && r.stages.length === 0 && (
                    <p className="build-approval-note">수동 승인 대기 단계가 없어요.</p>
                  )}
                </>
              )}
            </article>
          ))}
        </>
      )}
      <Dialog
        open={!!prepared}
        onOpenChange={(open) => {
          if (!open && !working.current) setPrepared(null);
        }}
      >
        <DialogContent
          className="build-approval-dialog"
          showCloseButton={!busy}
          onEscapeKeyDown={(e) => {
            if (working.current) e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (working.current) e.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {summary?.operation === "운영 반영 승인" ? "서비스에 적용" : summary?.operation} 확인
            </DialogTitle>
            <DialogDescription>
              아래 대상에 한 번 실행해요. 운영 서비스와 비용에 영향을 줄 수 있으니 확인해 주세요.
            </DialogDescription>
          </DialogHeader>
          {prepared && summary && (
            <>
              <dl className="build-approval-details">
                <div>
                  <dt>조직 · 계정</dt>
                  <dd>
                    <OrganizationName id={prepared.org} /> · {prepared.account.label}
                  </dd>
                </div>
                <div>
                  <dt>대상</dt>
                  <dd>
                    {summary.deployment?.name || summary.pipeline?.name}
                    <br />
                    {summary.deployment?.id || summary.pipeline?.id}
                  </dd>
                </div>
                {summary.environment && (
                  <div>
                    <dt>환경</dt>
                    <dd>{summary.environment === "production" ? "실제 서비스" : "미리보기"}</dd>
                  </div>
                )}
                {summary.sourceMode && (
                  <div>
                    <dt>배포 소스</dt>
                    <dd>
                      {summary.sourceMode}
                      {summary.deployment?.branch && ` · ${summary.deployment.branch}`}
                    </dd>
                  </div>
                )}
                {summary.deployment?.commit && (
                  <div>
                    <dt>소스 커밋</dt>
                    <dd>{summary.deployment.commit}</dd>
                  </div>
                )}
                {summary.stage && (
                  <div>
                    <dt>승인 단계</dt>
                    <dd>{summary.stage}</dd>
                  </div>
                )}
                {summary.reason && (
                  <div>
                    <dt>사유</dt>
                    <dd>{summary.reason}</dd>
                  </div>
                )}
                {summary.rebuild !== undefined && (
                  <div>
                    <dt>처리 방식</dt>
                    <dd>
                      {summary.rebuild ? "새로 빌드 후 배포" : "선택한 운영 배포로 도메인 변경"}
                    </dd>
                  </div>
                )}
              </dl>
              {withKeys(summary.stages ?? [], (s) => `${s.name}:${s.type}`).map(
                ({ key, item: s }) => (
                  <p key={key} className="build-approval-note">
                    {s.name} · {s.type}
                  </p>
                ),
              )}
              <p className="build-approval-note">{summary.note}</p>
              <p className="build-approval-note">
                {remaining
                  ? `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")} 남음 · 한 번 사용`
                  : "확인 시간이 지났어요. 닫고 다시 검토해 주세요."}
              </p>
            </>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setPrepared(null)}>
              취소
            </Button>
            <Button disabled={disabled || remaining === 0} onClick={() => void confirm()}>
              {busy
                ? "처리 중…"
                : (confirmationLabels[summary?.operation ?? ""] ?? "확인하고 배포")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

export function CloudReleaseDisclosure(props: {
  org: string;
  accountId: string;
  service: string;
  canExecute?: boolean;
}) {
  const [opened, setOpened] = useState(false);
  return (
    <details className="release-controls" onToggle={(e) => setOpened(e.currentTarget.open)}>
      <summary>배포 관리</summary>
      {opened && <CloudReleases {...props} />}
    </details>
  );
}
