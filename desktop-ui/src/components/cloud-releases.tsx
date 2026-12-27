import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { type DeploymentContext, scopeDeployments } from "@/lib/deployment-scope";
import { errorMessage } from "@/lib/error-text";
import { formatDateTime } from "@/lib/format";
import type { CloudReleaseQueue, CloudReleaseReceipt, PreparedRelease } from "@/lib/ipc.generated";
import { OrganizationName } from "@/lib/orgs";
import { currentText } from "@/lib/translation";
import { useDeploymentRefresh } from "@/lib/use-deployment-refresh";
import { call } from "@/lib/workspace";
import { RefreshCw, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { z } from "zod";
import { releaseError, releaseLoadError } from "./cloud-releases-text-policy";
import {
  domain,
  auditFailure,
  latestSource,
  noPipelines,
  noStages,
  pipeline,
  readOnly,
  redeploy,
  session,
  warning,
} from "./cloud-releases-text-policy";
import { releaseStates } from "./cloud-releases-text-policy";
import { DeploymentConfirmation, commitDeployment } from "./deployment-confirmation";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { StatusBadge } from "./ui/status-badge";
import "./cloud-build-approvals.css";
import "./cloud-releases.css";
import { withKeys } from "@/lib/keys";
const releaseStage = z.looseObject({ id: z.string().nullable(), name: z.string().nullable() });
const releaseRow = z.looseObject({
  id: z.string(),
  name: z.string().nullable(),
  state: z.string().nullable(),
  target: z.string().nullish(),
  branch: z.string().nullish(),
  commit: z.string().nullish(),
  stages: z.array(releaseStage).optional(),
});
type Row = z.infer<typeof releaseRow>;
export type ReleaseQueue = Omit<CloudReleaseQueue, "kind" | "rows" | "pipelines"> & {
  kind: "cloud-releases";
  rows: Row[];
  pipelines: Row[];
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
const releaseSummary = z.looseObject({
  operation: z.string(),
  sourceMode: z.string().optional(),
  reason: z.string().optional(),
  environment: z.string().optional(),
  rebuild: z.boolean().optional(),
  note: z.string().optional(),
  deployment: releaseRow.optional(),
  pipeline: releaseRow.optional(),
  stage: z.string().optional(),
  stages: z
    .array(z.looseObject({ name: z.string().nullable(), type: z.string().nullable() }))
    .optional(),
});
type Prepared = Omit<PreparedRelease, "summary"> & {
  request: Action;
  summary: z.infer<typeof releaseSummary>;
};
type Outcome = CloudReleaseReceipt;

function releaseConfirmation(t: Text, request: Action) {
  if (request.action === "vercel_promote")
    return {
      title: t("Confirm application to the service", "서비스에 적용 확인"),
      confirm: t("Confirm and apply", "확인하고 적용"),
    };
  if (request.action === "oracle_approve")
    return request.approve
      ? {
          title: t("Confirm deployment approval", "배포 승인 확인"),
          confirm: t("Confirm and approve", "확인하고 승인"),
        }
      : {
          title: t("Confirm deployment denial", "배포 거절 확인"),
          confirm: t("Confirm and deny", "확인하고 거절"),
        };
  return {
    title:
      request.action === "oracle_run"
        ? t("Confirm pipeline run", "파이프라인 실행 확인")
        : t("Confirm redeployment", "재배포 확인"),
    confirm: t("Confirm and deploy", "확인하고 배포"),
  };
}
function State({ value }: { value: string | null }) {
  const t = useText();
  const state = releaseStates(t)[value ?? ""];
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
  const t = useText();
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
        const v = await call("cloud_release_list", {
          org,
          accountId,
          deploymentId: null,
        });
        if (gen === version.current) {
          const filter = (rows: Row[]) =>
            scopeDeployments(
              [
                {
                  account: v.account,
                  target: "",
                  rows: rows.map((r) => ({ ...r, name: r.name ?? "", url: "" })),
                },
              ],
              contextRef.current,
            )[0]?.rows || [];
          setQueue({
            ...v,
            kind: "cloud-releases",
            rows: filter(z.array(releaseRow).parse(v.rows)),
            pipelines: filter(z.array(releaseRow).parse(v.pipelines)),
          });
        }
      },
      (e) => {
        if (gen === version.current) {
          setError(errorMessage(e, releaseError(currentText())));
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
  const review = async (request: Action) => {
    if (!canExecute || working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    setOutcome(null);
    const gen = version.current;
    await attempt(
      async () => {
        const p = await call("cloud_release_prepare", { org, accountId, request });
        if (gen === version.current)
          setPrepared({ ...p, request, summary: releaseSummary.parse(p.summary) });
      },
      (e) => {
        if (gen === version.current) setError(errorMessage(e, releaseLoadError(currentText())));
      },
      () => {
        working.current = false;
        if (gen === version.current) setBusy(false);
      },
    );
  };
  const confirm = () => {
    if (!canExecute || !prepared) return;
    void commitDeployment({
      lock: working,
      version,
      work: () => call("cloud_release_commit", { org, accountId, ticket: prepared.ticket }),
      complete: (result) => {
        setOutcome(result);
        setWatchUntil(result.accepted ? Date.now() + 120000 : 0);
      },
      setWorking: setBusy,
      close: () => setPrepared(null),
      report: setError,
      failure: t("The release operation could not be completed.", "릴리스 작업을 마치지 못했어요."),
      reload: async (failed) => {
        if (!failed) await load();
      },
    });
  };
  const detail = async (id: string) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError("");
    const gen = version.current;
    await attempt(
      async () => {
        const row = await call("cloud_release_list", { org, accountId, deploymentId: id });
        if (gen === version.current)
          setQueue((q) => (q ? { ...q, rows: q.rows.map((r) => (r.id === id ? row : r)) } : q));
      },
      (e) => {
        if (gen === version.current) setError(errorMessage(e, releaseLoadError(currentText())));
      },
      () => {
        working.current = false;
        if (gen === version.current) setBusy(false);
      },
    );
  };
  const released = releaseRow.pick({ id: true }).safeParse(outcome?.result).data;
  const trackedRelease = released ? queue?.rows.find((r) => r.id === released.id) : null;
  const awaitingRelease = !!outcome?.accepted && !trackedRelease && watchUntil > 0;
  useDeploymentRefresh(
    !busy &&
      !prepared &&
      !error &&
      !queue?.rows.some((r) => r.stages?.length) &&
      (awaitingRelease ||
        !!queue?.rows.some((r) =>
          ["IN_PROGRESS", "BUILDING", "QUEUED", "INITIALIZING", "ACCEPTED"].includes(r.state ?? ""),
        )),
    load,
  );
  const provider = service === "oci" ? "Oracle" : "Vercel";
  const confirmation = prepared && releaseConfirmation(t, prepared.request);
  const summary = prepared?.summary;
  const disabled = busy || !canExecute;
  return (
    <section
      className="build-approvals cloud-releases"
      aria-label={t("Run and approve {provider} deployments", "{provider} 배포 실행·승인", {
        provider,
      })}
    >
      <header>
        <div>
          <h3>
            <ShieldCheck size={16} />
            {t("Run and approve deployments", "배포 실행·승인")}
          </h3>
          <p>
            {queue?.account.label || (service === "oci" ? "Oracle DevOps" : provider)} ·{" "}
            <OrganizationName id={org} />
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("Refresh deployment runs", "배포 실행 목록 새로고침")}
          disabled={busy}
          onClick={() => void load()}
        >
          <RefreshCw />
        </Button>
      </header>
      {!canExecute && <p className="build-approval-note">{readOnly(t)}</p>}
      {service === "vercel" && <p className="build-approval-note">{redeploy(t)}</p>}
      {service === "vercel" && (
        <Checkbox
          className="deployment-check"
          checked={latest}
          disabled={busy}
          onChange={(on) => setLatest(on)}
        >
          {latestSource(t)}
        </Checkbox>
      )}
      {queue?.authentication === "security_token" && (
        <p className="build-approval-warning">{session(t, provider)}</p>
      )}
      <ErrorLine>{error}</ErrorLine>
      {busy && <output className="build-approval-note">{t("Checking…", "확인 중…")}</output>}
      {outcome && (
        <output
          data-block="div"
          className={`build-approval-outcome ${outcome.accepted ? "confirmed" : "unconfirmed"}`}
        >
          <strong>{outcome.message}</strong>
          {outcome.result &&
            typeof outcome.result === "object" &&
            "id" in outcome.result &&
            typeof outcome.result.id === "string" && (
              <span>{t("Request target {id}", "요청 대상 {id}", { id: outcome.result.id })}</span>
            )}
          {outcome.error && <span>{outcome.error}</span>}
          {!outcome.auditSaved && <span>{auditFailure(t)}</span>}
        </output>
      )}
      {queue && (
        <>
          <p className="build-approval-note">
            {t("Checked {date}", "{date} 확인", { date: formatDateTime(queue.checkedAt) })}
            {queue.limited ? t(" · Partial list", " · 일부 목록만 표시") : ""}
          </p>
          {service === "oci" && (
            <>
              <h4>{t("Deployment pipelines", "배포 파이프라인")}</h4>
              <p className="build-approval-note">{pipeline(t, provider)}</p>
              {!queue.pipelines.length && (
                <p className="build-approval-empty">{noPipelines(t, "GitHub Actions")}</p>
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
                    {t("Deploy", "배포하기")}
                  </Button>
                </article>
              ))}
              <h4>{t("Recent deployments · Waiting for approval", "최근 배포 · 승인 대기")}</h4>
              <label className="release-reason">
                {t("Reason for approval or denial", "승인·거절 사유")}
                <Input
                  value={reason}
                  maxLength={500}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder={t("Changes reviewed", "변경 내용 확인 완료")}
                  disabled={busy}
                />
              </label>
            </>
          )}
          {!queue.rows.length && (
            <p className="build-approval-empty">
              {t("There are no recent deployments to show.", "표시할 최근 배포가 없어요.")}
            </p>
          )}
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
                    disabled={disabled || !["READY", "ERROR", "CANCELED"].includes(r.state ?? "")}
                    onClick={() =>
                      void review({
                        action: "vercel_redeploy",
                        deployment: r.id,
                        production: false,
                        latest,
                      })
                    }
                  >
                    {t("Redeploy preview", "미리보기 재배포")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={disabled || !["READY", "ERROR", "CANCELED"].includes(r.state ?? "")}
                    onClick={() =>
                      void review({
                        action: "vercel_redeploy",
                        deployment: r.id,
                        production: true,
                        latest,
                      })
                    }
                  >
                    {t("Redeploy service", "서비스 재배포")}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={disabled || r.state !== "READY"}
                    onClick={() => void review({ action: "vercel_promote", deployment: r.id })}
                  >
                    {t("Apply to service", "서비스에 적용")}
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
                      {t("Review approval stages", "승인 단계 확인")}
                    </Button>
                  )}
                  {r.stages?.map((stage) => (
                    <div key={stage.id} className="release-stage">
                      <strong>{stage.name || stage.id}</strong>
                      <StatusBadge tone="warning">
                        {t("Waiting for approval", "승인 대기")}
                      </StatusBadge>
                      <div className="build-approval-actions">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={disabled || !reason.trim()}
                          onClick={() =>
                            void review({
                              action: "oracle_approve",
                              deployment: r.id,
                              stage: stage.id ?? "",
                              approve: false,
                              reason,
                            })
                          }
                        >
                          {t("Deny", "거절")}
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={disabled || !reason.trim()}
                          onClick={() =>
                            void review({
                              action: "oracle_approve",
                              deployment: r.id,
                              stage: stage.id ?? "",
                              approve: true,
                              reason,
                            })
                          }
                        >
                          {t("Approve", "승인")}
                        </Button>
                      </div>
                    </div>
                  ))}
                  {r.stages && r.stages.length === 0 && (
                    <p className="build-approval-note">{noStages(t)}</p>
                  )}
                </>
              )}
            </article>
          ))}
        </>
      )}
      <DeploymentConfirmation
        expiresAt={prepared?.expiresAt}
        busy={busy}
        disabled={disabled}
        confirmLabel={
          busy
            ? t("Working…", "처리 중…")
            : (confirmation?.confirm ?? t("Confirm and deploy", "확인하고 배포"))
        }
        countdown={(time) => t("{time} left · Single use", "{time} 남음 · 한 번 사용", { time })}
        onCancel={() => setPrepared(null)}
        onConfirm={confirm}
      >
        <DialogHeader>
          <DialogTitle>{confirmation?.title}</DialogTitle>
          <DialogDescription>{warning(t)}</DialogDescription>
        </DialogHeader>
        {prepared && summary && (
          <>
            <dl className="build-approval-details">
              <div>
                <dt>{t("Organization · Account", "조직 · 계정")}</dt>
                <dd>
                  <OrganizationName id={prepared.org} /> · {prepared.account.label}
                </dd>
              </div>
              <div>
                <dt>{t("Target", "대상")}</dt>
                <dd>
                  {summary.deployment?.name || summary.pipeline?.name}
                  <br />
                  {summary.deployment?.id || summary.pipeline?.id}
                </dd>
              </div>
              {summary.environment && (
                <div>
                  <dt>{t("Environment", "환경")}</dt>
                  <dd>
                    {summary.environment === "production"
                      ? t("Production", "실제 서비스")
                      : t("Preview", "미리보기")}
                  </dd>
                </div>
              )}
              {summary.sourceMode && (
                <div>
                  <dt>{t("Deployment source", "배포 소스")}</dt>
                  <dd>
                    {summary.sourceMode}
                    {summary.deployment?.branch && ` · ${summary.deployment.branch}`}
                  </dd>
                </div>
              )}
              {summary.deployment?.commit && (
                <div>
                  <dt>{t("Source commit", "소스 커밋")}</dt>
                  <dd>{summary.deployment.commit}</dd>
                </div>
              )}
              {summary.stage && (
                <div>
                  <dt>{t("Approval stage", "승인 단계")}</dt>
                  <dd>{summary.stage}</dd>
                </div>
              )}
              {summary.reason && (
                <div>
                  <dt>{t("Reason", "사유")}</dt>
                  <dd>{summary.reason}</dd>
                </div>
              )}
              {summary.rebuild !== undefined && (
                <div>
                  <dt>{t("Method", "처리 방식")}</dt>
                  <dd>
                    {summary.rebuild ? t("Build again and deploy", "새로 빌드 후 배포") : domain(t)}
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
          </>
        )}
      </DeploymentConfirmation>
    </section>
  );
}

export function CloudReleaseDisclosure(props: {
  org: string;
  accountId: string;
  service: string;
  canExecute?: boolean;
}) {
  const t = useText();
  const [opened, setOpened] = useState(false);
  return (
    <details className="release-controls" onToggle={(e) => setOpened(e.currentTarget.open)}>
      <summary>{t("Manage deployments", "배포 관리")}</summary>
      {opened && <CloudReleases {...props} />}
    </details>
  );
}
