import { ErrorLine } from "@/components/ui/error-line";
import { attempt } from "@/lib/attempt";
import { errorMessage, optionalSync } from "@/lib/error-text";
import { OrganizationName } from "@/lib/orgs";
import { useNow } from "@/lib/use-now";
import { call, nativeWorkspace } from "@/lib/workspace";
import { ArrowUpRight, Check, RefreshCw, ShieldCheck, TriangleAlert, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog";
import { Select } from "./ui/select";
import { StatusBadge } from "./ui/status-badge";
import "./cloud-build-approvals.css";
type Build = {
  id: string;
  project: string;
  region: string;
  status: string;
  approvalState: string;
  createdAt: string;
  trigger: string;
  repository: string;
  branch: string;
  tag: string;
  commit: string;
  url: string;
  decision: string;
  attempt?: { state: string; decision: string } | null;
};
export type BuildQueue = {
  kind: "cloud-builds";
  org: string;
  account: { id: string; label: string; identity: string };
  project: string;
  region: string;
  rows: Build[];
  checkedAt: string;
  canApprove: boolean;
  permissionError?: string | null;
  limited: boolean;
};
type Prepared = {
  ticket: string;
  expiresAt: number;
  decision: "APPROVED" | "REJECTED";
  build: Build;
  account: BuildQueue["account"];
  org: string;
};
type Outcome = {
  confirmed: boolean;
  decision: string;
  build: Build;
  message: string;
  error?: string | null;
  auditSaved: boolean;
};
const stamp = (value: string) => new Date(value).toLocaleString("ko-KR");
function ConsoleLink({ build }: { build: Build }) {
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
      콘솔·변경 내용
      <ArrowUpRight size={13} />
    </a>
  ) : null;
}
function BuildDetails({ build }: { build: Build }) {
  return (
    <dl className="build-approval-details">
      <div>
        <dt>빌드</dt>
        <dd>{build.id}</dd>
      </div>
      <div>
        <dt>프로젝트 · 리전</dt>
        <dd>
          {build.project} · {build.region}
        </dd>
      </div>
      <div>
        <dt>저장소</dt>
        <dd>{build.repository || "제공되지 않음"}</dd>
      </div>
      <div>
        <dt>브랜치·태그</dt>
        <dd>{build.branch || build.tag || "제공되지 않음"}</dd>
      </div>
      <div>
        <dt>커밋</dt>
        <dd>{build.commit || "제공되지 않음 — 콘솔에서 확인해 주세요"}</dd>
      </div>
      <div>
        <dt>트리거</dt>
        <dd>{build.trigger || "제공되지 않음"}</dd>
      </div>
    </dl>
  );
}
const regionNames: Record<string, string> = {
  global: "공용",
  "asia-northeast3": "서울",
  "asia-northeast1": "도쿄",
  "asia-northeast2": "오사카",
  "asia-east1": "대만",
  "asia-east2": "홍콩",
  "asia-southeast1": "싱가포르",
  "us-central1": "아이오와",
  "us-west1": "오리건",
  "europe-west1": "벨기에",
};
type RegionOption = { value: string; label: string };
function compareRegions(a: RegionOption, b: RegionOption) {
  if (a.value === "global") return -1;
  if (b.value === "global") return 1;
  return a.value.localeCompare(b.value);
}

const regionOptions = (options: RegionOption[]) =>
  options
    .map((o) => ({
      ...o,
      label: regionNames[o.value] ? `${regionNames[o.value]} · ${o.value}` : o.label,
    }))
    .sort(compareRegions);

function confirmationLabel(pending: string, decision?: Prepared["decision"]) {
  if (pending === "commit") return "처리 확인 중…";
  return decision === "APPROVED" ? "승인하고 빌드 시작" : "이 빌드 거절";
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
  const [region, setRegion] = useState(initial?.region || "global");
  const [queue, setQueue] = useState<BuildQueue | null>(initial || null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [pending, setPending] = useState("");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [regions, setRegions] = useState<{ value: string; label: string }[]>([
    { value: "global", label: "공용 · global" },
  ]);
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
          call<{ options: { value: string; label: string }[] }>("cloud_build_regions", {
            org,
            accountId,
            project,
          }),
        (e) => {
          throw new Error(errorMessage(e, "Cloud Build 지역 목록을 불러오지 못했어요."));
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
        const result = await call<BuildQueue>("cloud_build_list", {
          org,
          accountId,
          project,
          region,
        });
        if (gen === version.current) setQueue(result);
      },
      (e) => {
        if (gen === version.current) {
          setError(errorMessage(e, "Cloud Build 승인을 처리하지 못했어요."));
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
  const [regionsFor, setRegionsFor] = useState<string | null>(null);
  const [queueFor, setQueueFor] = useState<string | null>(null);
  if (regionsFor !== regionScope) {
    setRegionsFor(regionScope);
    setRegions([{ value: "global", label: "공용 · global" }]);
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
        if (live) setRegions(regionOptions(r.options));
      })
      .catch((e) => {
        if (live) setRegionError(errorMessage(e, "Cloud Build 정보를 불러오지 못했어요."));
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
  const clock = useNow(1000, !!prepared);
  const review = async (build: Build, decision: Prepared["decision"]) => {
    if (!canExecute || preparing.current || submitting.current) return;
    preparing.current = true;
    const gen = version.current;
    setPending(build.id);
    setError("");
    setOutcome(null);
    await attempt(
      async () => {
        const value = await call<Prepared>("cloud_build_prepare", {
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
          setError(errorMessage(e, "Cloud Build 정보를 불러오지 못했어요."));
      },
      () => {
        preparing.current = false;
        if (gen === version.current) setPending("");
      },
    );
  };
  const confirm = async () => {
    if (!canExecute || !prepared || submitting.current) return;
    submitting.current = true;
    const gen = version.current;
    setPending("commit");
    setError("");
    await attempt(
      async () => {
        const value = await call<Outcome>("cloud_build_commit", {
          org,
          accountId,
          ticket: prepared.ticket,
        });
        if (gen === version.current) {
          setOutcome(value);
          setPrepared(null);
          await load();
        }
      },
      async (e) => {
        if (gen === version.current) {
          setPrepared(null);
          setError(errorMessage(e, "Cloud Build 승인을 처리하지 못했어요."));
          await load();
          setError(errorMessage(e, "Cloud Build 승인을 처리하지 못했어요."));
        }
      },
      () => {
        submitting.current = false;
        if (gen === version.current) setPending("");
      },
    );
  };
  const remaining = prepared ? Math.max(0, Math.ceil((prepared.expiresAt - clock) / 1000)) : 0;
  const canReview = canExecute && queue?.canApprove && !pending;
  const canConfirm = canExecute && !pending && remaining !== 0;
  return (
    <section className="build-approvals" aria-label="Cloud Build 승인 대기">
      <header>
        <div>
          <h3>
            <ShieldCheck size={16} />
            빌드 승인 대기
          </h3>
          <p>
            {project} · {queue?.account.label || "GCP"} · Cloud Build
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="빌드 승인 목록 새로고침"
          disabled={!usable || loading || !!pending}
          onClick={() => void load()}
        >
          <RefreshCw />
        </Button>
      </header>
      {!usable ? (
        <p className="build-approval-note">승인·거절은 Mac 티투이의 확인창에서 처리할 수 있어요.</p>
      ) : (
        <>
          {!canExecute && <p className="build-approval-note">이 기기는 조회 전용이에요.</p>}
          <div className="build-region">
            <label>
              빌드 리전
              <Select
                label="Cloud Build 리전"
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
            {regionLoading && <output data-inline="span">리전 불러오는 중…</output>}
            {regionError && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void loadRegions()
                    .then((r) => {
                      if (r) setRegions(regionOptions(r.options));
                    })
                    .catch((e) =>
                      setRegionError(errorMessage(e, "Cloud Build 승인을 처리하지 못했어요.")),
                    )
                    .finally(() => setRegionLoading(false));
                }}
              >
                리전 다시 불러오기
              </Button>
            )}
          </div>
          {regionError && (
            <p className="build-approval-warning">리전 목록을 가져오지 못했어요. {regionError}</p>
          )}
          <p className="build-approval-note">
            선택한 리전만 조회해요. 승인하면 설정된 빌드·배포가 실행되고 비용이 발생할 수 있어요.
          </p>
          {loading && (
            <output className="build-approval-note">대기 빌드와 계정 권한 확인 중…</output>
          )}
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
              {!outcome.auditSaved && (
                <p>결과 기록 저장을 완료하지 못했어요. 재전송하지 말고 콘솔을 확인해 주세요.</p>
              )}
              <ConsoleLink build={outcome.build} />
            </output>
          )}
          {queue && !loading && (
            <>
              <p className="build-approval-note">
                {stamp(queue.checkedAt)} 확인 · {queue.region} · {queue.rows.length}
                {queue.limited ? "+" : ""}개 대기
              </p>
              {!queue.canApprove && (
                <p className="build-approval-warning">
                  {queue.permissionError ||
                    "현재 계정에는 승인 권한이 없어요. Cloud Build Approver 권한을 확인해 주세요."}
                </p>
              )}
              {!queue.rows.length && (
                <p className="build-approval-empty">이 리전에 승인 대기 중인 빌드가 없어요.</p>
              )}
              {queue.rows.map((build) => (
                <article className="build-approval-row" key={build.id}>
                  <div className="build-approval-title">
                    <strong>{build.repository || build.trigger || build.id.slice(0, 8)}</strong>
                    <StatusBadge tone="warning">승인 대기</StatusBadge>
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
                        거절
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!canReview || !!build.attempt}
                        onClick={() => void review(build, "APPROVED")}
                      >
                        <Check size={14} />
                        승인
                      </Button>
                    </div>
                  </div>
                  {pending === build.id && <output>최신 상태 확인 중…</output>}
                  {build.attempt && (
                    <p className="build-approval-warning">
                      이 빌드는 이미 처리 시도했어요. 중복 전송하지 않도록 콘솔에서 결과를 확인해
                      주세요.
                    </p>
                  )}
                </article>
              ))}
              {queue.limited && (
                <p className="build-approval-note">
                  최대 50개를 표시했어요. 나머지는 Google Cloud 콘솔에서 확인해 주세요.
                </p>
              )}
            </>
          )}
        </>
      )}
      <Dialog
        open={!!prepared}
        onOpenChange={(open) => {
          if (!open && !submitting.current) setPrepared(null);
        }}
      >
        <DialogContent
          className="build-approval-dialog"
          showCloseButton={!pending}
          onEscapeKeyDown={(e) => {
            if (submitting.current) e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (submitting.current) e.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {prepared?.decision === "APPROVED"
                ? "이 빌드를 승인할까요?"
                : "이 빌드를 거절할까요?"}
            </DialogTitle>
            <DialogDescription>
              {prepared?.decision === "APPROVED"
                ? "설정된 빌드·배포가 시작될 수 있어요. 프로젝트와 커밋을 확인해 주세요."
                : "이 빌드는 실행되지 않아요. 되돌리려면 새 빌드가 필요할 수 있어요."}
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
              <p className="build-approval-note">
                {remaining
                  ? `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, "0")} 안에 확인 · 한 번만 처리`
                  : "확인 시간이 지났어요. 닫고 다시 검토해 주세요."}
              </p>
            </>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={!!pending} onClick={() => setPrepared(null)}>
              취소
            </Button>
            <Button disabled={!canConfirm} onClick={() => void confirm()}>
              {confirmationLabel(pending, prepared?.decision)}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
