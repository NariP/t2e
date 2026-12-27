import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage, optionalSync } from "@/lib/error-text";
import { formatDateTime } from "@/lib/format";
import type {
  BuildDecisionReceipt,
  CloudBuildQueue,
  JsonValue,
  Build as NativeBuild,
  PreparedBuildDecision,
} from "@/lib/ipc.generated";
import { OrganizationName } from "@/lib/orgs";
import { currentText } from "@/lib/translation";
import { call, nativeWorkspace } from "@/lib/workspace";
import { ArrowUpRight, Check, RefreshCw, ShieldCheck, TriangleAlert, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  approvalError,
  auditFailure,
  checking,
  denyWarning,
  desktopOnly,
  empty,
  limit,
  loadError,
  permission,
  processed,
  regionLoadError,
  scope,
  warning,
} from "./cloud-build-approvals-text-policy";
import { regionNames } from "./cloud-build-approvals-text-policy";
import { DeploymentConfirmation, commitDeployment } from "./deployment-confirmation";
import { Button } from "./ui/button";
import { DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Select } from "./ui/select";
import { StatusBadge } from "./ui/status-badge";
import "./cloud-build-approvals.css";
type Build = NativeBuild & { attempt?: JsonValue };
export type BuildQueue = Omit<CloudBuildQueue, "kind"> & { kind: "cloud-builds" };
type Prepared = PreparedBuildDecision;
type Outcome = BuildDecisionReceipt;

function ConsoleLink({ build }: { build: Build }) {
  const t = useText();
  let href: string | undefined;
  optionalSync(() => {
    const u = new URL(build.url);
    if (
      u.protocol === "https:" &&
      u.hostname === "console.cloud.google.com" &&
      !u.username &&
      !u.password
    )
      href = u.href;
  });
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {t("Console and changes", "콘솔·변경 내용")}
      <ArrowUpRight size={13} />
    </a>
  ) : null;
}
function BuildDetails({ build }: { build: Build }) {
  const t = useText();
  return (
    <dl className="build-approval-details">
      <div>
        <dt>{t("Build", "빌드")}</dt>
        <dd>{build.id}</dd>
      </div>
      <div>
        <dt>{t("Project · Region", "프로젝트 · 리전")}</dt>
        <dd>
          {build.project} · {build.region}
        </dd>
      </div>
      <div>
        <dt>{t("Repository", "저장소")}</dt>
        <dd>{build.repository || t("Not provided", "제공되지 않음")}</dd>
      </div>
      <div>
        <dt>{t("Branch or tag", "브랜치·태그")}</dt>
        <dd>{build.branch || build.tag || t("Not provided", "제공되지 않음")}</dd>
      </div>
      <div>
        <dt>{t("Commit", "커밋")}</dt>
        <dd>
          {build.commit ||
            t("Not provided — check the console", "제공되지 않음 — 콘솔에서 확인해 주세요")}
        </dd>
      </div>
      <div>
        <dt>{t("Trigger", "트리거")}</dt>
        <dd>{build.trigger || t("Not provided", "제공되지 않음")}</dd>
      </div>
    </dl>
  );
}

type RegionOption = { value: string; label: string };
function compareRegions(a: RegionOption, b: RegionOption) {
  if (a.value === "global") return -1;
  if (b.value === "global") return 1;
  return a.value.localeCompare(b.value);
}

const regionOptions = (t: Text, options: RegionOption[]) =>
  options
    .map((o) => ({
      ...o,
      label: regionNames(t)[o.value] ? `${regionNames(t)[o.value]} · ${o.value}` : o.label,
    }))
    .sort(compareRegions);

function confirmationLabel(t: Text, pending: string, decision?: Prepared["decision"]) {
  if (pending === "commit") return t("Checking the result…", "처리 확인 중…");
  return decision === "APPROVED"
    ? t("Approve and start build", "승인하고 빌드 시작")
    : t("Deny this build", "이 빌드 거절");
}
export function CloudBuildApprovals({
  org,
  accountId,
  project,
  initial,
  canExecute = true,
}: {
  org: string;
  accountId: string;
  project: string;
  initial?: BuildQueue;
  canExecute?: boolean;
}) {
  const t = useText();
  const [region, setRegion] = useState(initial?.region || "global");
  const [queue, setQueue] = useState<BuildQueue | null>(initial || null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [pending, setPending] = useState("");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [regionData, setRegionData] = useState<RegionOption[]>([
    { value: "global", label: "global" },
  ]);
  const regions = regionOptions(t, regionData);
  const [regionError, setRegionError] = useState("");
  const [regionLoading, setRegionLoading] = useState(false);
  const version = useRef(0);
  const submitting = useRef(false);
  const preparing = useRef(false);
  const usable = nativeWorkspace;
  const fetchRegions = useCallback(
    () =>
      attempt(
        () =>
          call("cloud_build_regions", {
            org,
            accountId,
            project,
          }),
        (e) => {
          throw new Error(errorMessage(e, regionLoadError(currentText(), "Cloud Build")));
        },
      ),
    [org, accountId, project],
  );
  const loadRegions = async () => {
    if (!usable) return;
    setRegionLoading(true);
    setRegionError("");
    return await fetchRegions();
  };
  const fetchQueue = useCallback(async () => {
    const gen = version.current;
    await attempt(
      async () => {
        const result = await call("cloud_build_list", {
          org,
          accountId,
          project,
          region,
        });
        if (gen === version.current) setQueue({ ...result, kind: "cloud-builds" });
      },
      (e) => {
        if (gen === version.current) {
          setError(errorMessage(e, approvalError(currentText(), "Cloud Build")));
          setQueue(null);
        }
      },
      () => {
        if (gen === version.current) setLoading(false);
      },
    );
  }, [org, accountId, project, region]);
  const load = async () => {
    if (!usable) return;
    setLoading(true);
    setError("");
    await fetchQueue();
  };
  const regionScope = `${org}\n${accountId}\n${project}`;
  const queueScope = `${regionScope}\n${region}`;
  const [regionsFor, setRegionDataFor] = useState<string | null>(null);
  const [queueFor, setQueueFor] = useState<string | null>(null);
  if (regionsFor !== regionScope) {
    setRegionDataFor(regionScope);
    setRegionData([{ value: "global", label: "global" }]);
    if (usable) {
      setRegionLoading(true);
      setRegionError("");
    }
  }
  if (queueFor !== queueScope) {
    setQueueFor(queueScope);
    setPrepared(null);
    setOutcome(null);
    setError("");
    setQueue(null);
    if (usable) setLoading(true);
  }
  useEffect(() => {
    if (!usable) return;
    let live = true;
    void fetchRegions()
      .then((r) => {
        if (live) setRegionData(r.options);
      })
      .catch((e) => {
        if (live) setRegionError(errorMessage(e, loadError(currentText(), "Cloud Build")));
      })
      .finally(() => {
        if (live) setRegionLoading(false);
      });
    return () => {
      live = false;
    };
  }, [fetchRegions, usable]);
  useEffect(() => {
    const counter = version;
    counter.current++;
    if (usable) void fetchQueue();
    return () => {
      counter.current++;
    };
  }, [fetchQueue, usable]);
  const review = async (build: Build, decision: Prepared["decision"]) => {
    if (!canExecute || preparing.current || submitting.current) return;
    preparing.current = true;
    const gen = version.current;
    setPending(build.id);
    setError("");
    setOutcome(null);
    await attempt(
      async () => {
        const value = await call("cloud_build_prepare", {
          org,
          accountId,
          project,
          region,
          buildId: build.id,
          decision,
        });
        if (gen === version.current) setPrepared(value);
      },
      (e) => {
        if (gen === version.current)
          setError(errorMessage(e, loadError(currentText(), "Cloud Build")));
      },
      () => {
        preparing.current = false;
        if (gen === version.current) setPending("");
      },
    );
  };
  const confirm = () => {
    if (!canExecute || !prepared) return;
    void commitDeployment({
      lock: submitting,
      version,
      work: () => call("cloud_build_commit", { org, accountId, ticket: prepared.ticket }),
      complete: setOutcome,
      setWorking: (v) => setPending(v ? "commit" : ""),
      close: () => setPrepared(null),
      report: setError,
      failure: approvalError(t, "Cloud Build"),
      reload: load,
    });
  };
  const canReview = canExecute && queue?.canApprove && !pending;
  return (
    <section
      className="build-approvals"
      aria-label={t("Cloud Build approvals", "Cloud Build 승인 대기")}
    >
      <header>
        <div>
          <h3>
            <ShieldCheck size={16} />
            {t("Builds waiting for approval", "빌드 승인 대기")}
          </h3>
          <p>
            {project} · {queue?.account.label || "GCP"} · Cloud Build
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("Refresh build approvals", "빌드 승인 목록 새로고침")}
          disabled={!usable || loading || !!pending}
          onClick={() => void load()}
        >
          <RefreshCw />
        </Button>
      </header>
      {!usable ? (
        <p className="build-approval-note">{desktopOnly(t)}</p>
      ) : (
        <>
          {!canExecute && (
            <p className="build-approval-note">
              {t("This device is read-only.", "이 기기는 조회 전용이에요.")}
            </p>
          )}
          <div className="build-region">
            <label>
              {t("Build region", "빌드 리전")}
              <Select
                label={t("Cloud Build region", "Cloud Build 리전")}
                value={region}
                options={
                  regions.some((r) => r.value === region)
                    ? regions
                    : [{ value: region, label: region }, ...regions]
                }
                onValueChange={setRegion}
                disabled={!!pending || regionLoading}
              />
            </label>
            {regionLoading && (
              <output data-inline="span">{t("Loading regions…", "리전 불러오는 중…")}</output>
            )}
            {regionError && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void loadRegions()
                    .then((r) => {
                      if (r) setRegionData(r.options);
                    })
                    .catch((e) =>
                      setRegionError(errorMessage(e, approvalError(currentText(), "Cloud Build"))),
                    )
                    .finally(() => setRegionLoading(false));
                }}
              >
                {t("Reload regions", "리전 다시 불러오기")}
              </Button>
            )}
          </div>
          {regionError && (
            <p className="build-approval-warning">
              {t(
                "Could not load the region list. {error}",
                "리전 목록을 가져오지 못했어요. {error}",
                { error: regionError },
              )}
            </p>
          )}
          <p className="build-approval-note">{scope(t)}</p>
          {loading && <output className="build-approval-note">{checking(t)}</output>}
          {error && (
            <ErrorLine>
              <TriangleAlert size={15} />
              {error}
            </ErrorLine>
          )}
          {outcome && (
            <output
              data-block="div"
              className={`build-approval-outcome ${outcome.confirmed ? "confirmed" : "unconfirmed"}`}
            >
              <strong>{outcome.message}</strong>
              <span>{outcome.build.id}</span>
              {outcome.error && !outcome.confirmed && <ErrorLine>{outcome.error}</ErrorLine>}
              {!outcome.auditSaved && <p>{auditFailure(t)}</p>}
              <ConsoleLink build={outcome.build} />
            </output>
          )}
          {queue && !loading && (
            <>
              <p className="build-approval-note">
                {t(
                  "Checked {date} · {region} · {count} waiting",
                  "{date} 확인 · {region} · {count}개 대기",
                  {
                    date: formatDateTime(queue.checkedAt),
                    region: queue.region,
                    count: queue.rows.length + (queue.limited ? "+" : ""),
                  },
                )}
              </p>
              {!queue.canApprove && (
                <p className="build-approval-warning">
                  {queue.permissionError || permission(t, "Cloud Build")}
                </p>
              )}
              {!queue.rows.length && <p className="build-approval-empty">{empty(t)}</p>}
              {queue.rows.map((build) => (
                <article className="build-approval-row" key={build.id}>
                  <div className="build-approval-title">
                    <strong>{build.repository || build.trigger || build.id.slice(0, 8)}</strong>
                    <StatusBadge tone="warning">
                      {t("Waiting for approval", "승인 대기")}
                    </StatusBadge>
                  </div>
                  <BuildDetails build={build} />
                  <div className="build-approval-actions">
                    <ConsoleLink build={build} />
                    <div>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!canReview || !!build.attempt}
                        onClick={() => void review(build, "REJECTED")}
                      >
                        <X size={14} />
                        {t("Deny", "거절")}
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!canReview || !!build.attempt}
                        onClick={() => void review(build, "APPROVED")}
                      >
                        <Check size={14} />
                        {t("Approve", "승인")}
                      </Button>
                    </div>
                  </div>
                  {pending === build.id && (
                    <output>{t("Checking the latest status…", "최신 상태 확인 중…")}</output>
                  )}
                  {build.attempt && <p className="build-approval-warning">{processed(t)}</p>}
                </article>
              ))}
              {queue.limited && <p className="build-approval-note">{limit(t, "Google Cloud")}</p>}
            </>
          )}
        </>
      )}
      <DeploymentConfirmation
        expiresAt={prepared?.expiresAt}
        busy={!!pending}
        disabled={!canExecute}
        confirmLabel={confirmationLabel(t, pending, prepared?.decision)}
        countdown={(time) =>
          t("{time} to confirm · Processed only once", "{time} 안에 확인 · 한 번만 처리", { time })
        }
        onCancel={() => setPrepared(null)}
        onConfirm={confirm}
      >
        <DialogHeader>
          <DialogTitle>
            {prepared?.decision === "APPROVED"
              ? t("Approve this build?", "이 빌드를 승인할까요?")
              : t("Deny this build?", "이 빌드를 거절할까요?")}
          </DialogTitle>
          <DialogDescription>
            {prepared?.decision === "APPROVED" ? warning(t) : denyWarning(t)}
          </DialogDescription>
        </DialogHeader>
        {prepared && (
          <>
            <p className="build-approval-note">
              <OrganizationName id={prepared.org} /> · {prepared.account.label}
              <br />
              {prepared.account.identity}
            </p>
            <BuildDetails build={prepared.build} />
            <ConsoleLink build={prepared.build} />
          </>
        )}
      </DeploymentConfirmation>
    </section>
  );
}
