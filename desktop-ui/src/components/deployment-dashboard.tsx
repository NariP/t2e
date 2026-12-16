import { attempt } from "@/lib/attempt";
import { useSession, useSyncedProjects } from "@/lib/bots";
import { isDeploymentActivity } from "@/lib/deployment-activity";
import { type DeploymentContext, scopeDeployments } from "@/lib/deployment-scope";
import { errorMessage, optionalSync } from "@/lib/error-text";
import { organizationName, useOrganizations } from "@/lib/orgs";
import { signals } from "@/lib/signals";
import { useNow } from "@/lib/use-now";
import { useWorkspaceProjects } from "@/lib/use-workspace";
import { type Session, call, nativeWorkspace } from "@/lib/workspace";
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronRight,
  Cloud,
  RefreshCw,
  Search,
  TriangleAlert,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChatLink } from "./chat-link";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { StatusBadge, type StatusTone } from "./ui/status-badge";
import { AppTabs } from "./ui/tabs";
import { useWorkbench } from "./workbench";
import "./deployment-dashboard.css";
import { type BuildQueue, CloudBuildApprovals } from "./cloud-build-approvals";
import { CloudReleaseDisclosure, CloudReleases, type ReleaseQueue } from "./cloud-releases";
import { type ActionsData, GitHubActions } from "./github-actions";
import { ServerDeployment } from "./server-deployment";
type Resource = {
  id: string;
  name: string;
  kind: string;
  state: string;
  health: string;
  region: string;
  updatedAt: string | null;
  url: string;
  detail: string;
};
type DeploymentLink = {
  id: string;
  host: string;
  label: string;
  note: string;
  server?: string | null;
  github: null | { accountId: string; repo: string; workflowId: number; reference: string };
};
type Snapshot = {
  deploymentLinks?: DeploymentLink[];
  account: { id: string; org: string; service: string; label: string; kind: string };
  target: string;
  rows: Resource[];
  groups: { kind: string; count?: number; error?: string | null; limited?: boolean }[];
  checkedAt: string | null;
  attemptedAt: string | null;
  stale: boolean;
  error?: string | null;
  note?: string;
  limited?: boolean;
};
type Overview = { org: string; accounts: Snapshot[] };
const kinds: Record<string, string> = {
  repository: "저장소",
  project: "프로젝트",
  services: "Cloud Run",
  jobs: "Cloud Run 작업",
  instances: "Compute VM",
  instance: "Compute VM",
  deployment: "배포",
};
const states: Record<string, string> = {
  AVAILABLE: "접근 가능",
  ARCHIVED: "보관됨",
  READY: "준비됨",
  ERROR: "배포 실패",
  BUILDING: "빌드 중",
  QUEUED: "대기",
  INITIALIZING: "준비 중",
  CANCELED: "취소",
  RUNNING: "실행 중",
  STOPPED: "중지",
  TERMINATED: "종료",
  TERMINATING: "종료 중",
  STOPPING: "중지 중",
  STARTING: "시작 중",
  PROVISIONING: "생성 중",
  STAGING: "준비 중",
  UPDATING: "갱신 중",
  NOT_READY: "준비 안 됨",
  UNKNOWN: "확인 필요",
  NO_EXECUTION_DATA: "실행 정보 없음",
  SUCCEEDED: "실행 성공",
  FAILED: "실행 실패",
  ACTIVE: "활성",
  DELETE_REQUESTED: "삭제 대기",
};
const when = (at: string | null) =>
  at
    ? new Date(at).toLocaleString("ko-KR", {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "조회 전";
const isIssue = (s: Snapshot) =>
  !!s.error || s.groups?.some((g) => !!g.error) || s.rows?.some((r) => r.health === "error");
function safeConsole(url: string) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" &&
      ["console.cloud.google.com", "cloud.oracle.com", "vercel.com", "github.com"].includes(
        u.hostname,
      ) &&
      !u.username &&
      !u.password
      ? u.href
      : undefined;
  } catch {
    return undefined;
  }
}
const healthTones: Record<string, StatusTone> = {
  healthy: "success",
  progress: "info",
  error: "error",
};
function State({ row }: { row: Resource }) {
  return (
    <StatusBadge tone={healthTones[row.health] ?? "neutral"}>
      {states[row.state] || row.state || "확인 필요"}
    </StatusBadge>
  );
}
function Counts({ items }: { items: Snapshot[] }) {
  const resources = items
    .flatMap((s) => s.rows || [])
    .filter((r) => !["project", "repository"].includes(r.kind));
  return (
    <div className="deployment-counts">
      <span>
        <b>{items.length}</b> 연결
      </span>
      <span>
        <b>{resources.length}</b> 조회된 항목
      </span>
      <span className={items.some(isIssue) ? "attention" : ""}>
        <b>{items.filter(isIssue).length}</b> 확인 필요
      </span>
    </div>
  );
}
function emptySnapshotMessage(snapshot: Snapshot) {
  if (snapshot.error || snapshot.groups?.some((group) => group.error))
    return "조회하지 못했어요. 연결과 권한을 확인해 주세요.";
  if (snapshot.checkedAt) return "조회한 범위에 항목이 없어요.";
  return "새로고침하면 실제 상태를 가져와요.";
}
function Rows({
  snapshot,
  compact = false,
  onProject,
}: { snapshot: Snapshot; compact?: boolean; onProject?: (id: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const rows = snapshot.rows || [];
  const limit = compact ? 4 : 8;
  const visible = expanded ? rows : rows.slice(0, limit);
  return (
    <>
      <div className="deployment-rows">
        {visible.map((r) => (
          <div className="deployment-row" key={r.id}>
            <div className="deployment-row-main">
              {["project", "repository"].includes(r.kind) && onProject ? (
                <Button
                  variant="link"
                  size="sm"
                  className="deployment-project"
                  onClick={() => onProject(r.id)}
                >
                  {r.name || r.id}
                  <ChevronRight size={14} aria-hidden="true" />
                </Button>
              ) : (
                <strong>{r.name || r.id}</strong>
              )}
              <span>
                {kinds[r.kind] || r.kind}
                {r.region && ` · ${r.region}`}
              </span>
              {r.detail && !["project", "repository"].includes(r.kind) && <small>{r.detail}</small>}
            </div>
            <div className="deployment-row-end">
              <State row={r} />
              {r.updatedAt && <time dateTime={r.updatedAt}>{when(r.updatedAt)}</time>}
              {safeConsole(r.url) && (
                <ChatLink href={safeConsole(r.url)} title={`${r.name} 콘솔 열기`}>
                  <ArrowUpRight size={15} />
                </ChatLink>
              )}
            </div>
          </div>
        ))}
      </div>
      {rows.length > visible.length && (
        <Button variant="ghost" size="sm" onClick={() => setExpanded(true)}>
          더 보기 · {rows.length - visible.length}개
        </Button>
      )}
      {expanded && rows.length > limit && (
        <Button variant="ghost" size="sm" onClick={() => setExpanded(false)}>
          접기
        </Button>
      )}
      {!rows.length && <p className="deployment-empty">{emptySnapshotMessage(snapshot)}</p>}
    </>
  );
}
function SnapshotBody({
  snapshot,
  onProject,
  compact = false,
}: { snapshot: Snapshot; onProject?: (id: string) => void; compact?: boolean }) {
  const clock = useNow(60000);
  const stale =
    snapshot.stale ||
    !snapshot.checkedAt ||
    clock - new Date(snapshot.checkedAt).getTime() > 300000;
  return (
    <>
      <div className="deployment-freshness">
        <time>마지막 성공 {when(snapshot.checkedAt)}</time>
        {stale && <StatusBadge tone="warning">최신 확인 필요</StatusBadge>}
        {snapshot.error && snapshot.checkedAt && <StatusBadge>이전 조회 결과</StatusBadge>}
      </div>
      {snapshot.error && (
        <p className="deployment-error" role="alert">
          <TriangleAlert size={15} />
          <span>
            {snapshot.error}
            {snapshot.attemptedAt && <small>조회 시도 {when(snapshot.attemptedAt)}</small>}
          </span>
        </p>
      )}
      <Rows snapshot={snapshot} onProject={onProject} compact={compact} />
      {snapshot.groups
        ?.filter((g) => g.error)
        .map((g) => (
          <p className="deployment-error" key={g.kind}>
            <TriangleAlert size={14} />
            <span>
              {kinds[g.kind] || g.kind}: {g.error}
            </span>
          </p>
        ))}
      {snapshot.note && (
        <details className="deployment-explanation">
          <summary>조회 범위</summary>
          <p>{snapshot.note}</p>
        </details>
      )}
      {(snapshot.limited || snapshot.groups?.some((g) => g.limited)) && (
        <p className="deployment-note">일부 목록만 표시했어요. 전체는 콘솔에서 확인하세요.</p>
      )}
    </>
  );
}
function ServerDeployments({
  snapshot,
  org,
  canExecute,
}: { snapshot: Snapshot; org: string; canExecute: boolean }) {
  const [opened, setOpened] = useState("");
  if (!snapshot.deploymentLinks?.length) return null;
  function renderDeploymentAction(t: DeploymentLink) {
    if (t.github) {
      const isOpen = opened === t.id;
      return (
        <Button
          size="sm"
          variant="outline"
          aria-expanded={isOpen}
          onClick={() => setOpened(isOpen ? "" : t.id)}
        >
          {isOpen ? "접기" : "배포·승인"}
        </Button>
      );
    }
    if (!t.server) return <span className="deployment-note">연결 안 됨</span>;
    return (
      <ServerDeployment
        key={`${org}:${t.id}`}
        org={org}
        accountId={snapshot.account.id}
        target={t.server}
        label={t.label}
        canExecute={canExecute}
      />
    );
  }
  return (
    <div className="server-deployments">
      <h4>서버 앱 배포</h4>
      {snapshot.deploymentLinks.map((t) => (
        <section key={t.id} className="server-deployment">
          <header>
            <div>
              <strong>{t.label}</strong>
              <small>
                {t.host}
                {t.github && ` · ${t.github.reference}`}
              </small>
            </div>
            {renderDeploymentAction(t)}
          </header>
          <details className="deployment-explanation">
            <summary>배포 방식</summary>
            <p>{t.note}</p>
          </details>
          {opened === t.id && t.github && (
            <GitHubActions
              key={`${org}:${t.id}`}
              org={org}
              accountId={t.github.accountId}
              repo={t.github.repo}
              preset={{
                workflowId: t.github.workflowId,
                reference: t.github.reference,
                host: t.host,
                label: t.label,
              }}
              canExecute={canExecute}
            />
          )}
        </section>
      ))}
    </div>
  );
}
export function DeploymentDashboard({
  org,
  active = true,
  onAccounts,
  canExecute = true,
  context,
}: {
  org: string;
  active?: boolean;
  onAccounts?: () => void;
  canExecute?: boolean;
  context?: DeploymentContext;
}) {
  const orgs = useOrganizations();
  const [data, setData] = useState<Overview>({ org, accounts: [] });
  const [detail, setDetail] = useState<Snapshot | null>(null);
  const [loading, setLoading] = useState(active && nativeWorkspace);
  const [error, setError] = useState("");
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [issues, setIssues] = useState(false);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [batch, setBatch] = useState(false);
  const generation = useRef(0);
  const detailTarget = useRef("");
  const usable = nativeWorkspace;
  const fetchOverview = useCallback(async () => {
    const gen = generation.current;
    await attempt(
      async () => {
        const v = await call<Overview>("deployment_dashboard", {
          org,
          accountId: null,
          target: null,
          refresh: false,
        });
        if (gen === generation.current) {
          setData(v);
          setError("");
        }
      },
      (e) => {
        if (gen === generation.current) setError(errorMessage(e, "배포 상황을 불러오지 못했어요."));
      },
      () => {
        if (gen === generation.current) setLoading(false);
      },
    );
  }, [org]);
  const load = useCallback(async () => {
    if (!usable) return;
    setLoading(true);
    await fetchOverview();
  }, [fetchOverview, usable]);
  const scope = `${org}\n${active}\n${context?.session?.id}\n${context?.project?.id}`;
  const [scopeFor, setScopeFor] = useState(scope);
  if (scopeFor !== scope) {
    setScopeFor(scope);
    setData({ org, accounts: [] });
    setDetail(null);
    setBusy(new Set());
    setBatch(false);
    setError("");
    if (active && usable) setLoading(true);
  }
  const activeScope = useRef("");
  useEffect(() => {
    const counter = generation;
    counter.current++;
    activeScope.current = scope;
    detailTarget.current = "";
    if (active && usable) void fetchOverview();
    return () => {
      counter.current++;
    };
  }, [active, usable, scope, fetchOverview]);
  signals.deploymentsChange.useOn(() => void load(), active);
  const refresh = async (s: Snapshot, target = "") => {
    const gen = generation.current;
    const key = `${s.account.id}:${target}`;
    setBusy((old) => new Set([...old, key]));
    return await attempt(
      async () => {
        const result = await call<Snapshot>("deployment_dashboard", {
          org,
          accountId: s.account.id,
          target,
          refresh: true,
        });
        if (gen !== generation.current) return;
        if (target) {
          if (detailTarget.current === key) setDetail(result);
        } else
          setData((old) => ({
            ...old,
            accounts: old.accounts.map((a) => (a.account.id === s.account.id ? result : a)),
          }));
        return result;
      },
      (e) => {
        if (gen === generation.current) setError(errorMessage(e, "배포 상황을 불러오지 못했어요."));
      },
      () => {
        if (gen === generation.current)
          setBusy((old) => {
            const next = new Set(old);
            next.delete(key);
            return next;
          });
      },
    );
  };
  const project = async (s: Snapshot, id: string) => {
    if (s.account.service === "github") {
      setDetail({ ...s, target: id });
      return;
    }
    const gen = generation.current;
    const key = `${s.account.id}:${id}`;
    detailTarget.current = key;
    const empty = {
      ...s,
      target: id,
      rows: [],
      groups: [],
      checkedAt: null,
      attemptedAt: null,
      stale: true,
      error: null,
      note: "프로젝트 상태를 조회하고 있어요.",
    };
    setDetail(empty);
    return await attempt(
      async () => {
        const cached = await call<Snapshot>("deployment_dashboard", {
          org,
          accountId: s.account.id,
          target: id,
          refresh: false,
        });
        if (gen !== generation.current || detailTarget.current !== key) return;
        setDetail(cached);
        await refresh(s, id);
      },
      (e) => {
        if (gen === generation.current) setError(errorMessage(e, "배포 상황을 불러오지 못했어요."));
      },
    );
  };
  const scopedAccounts = useMemo(
    () => scopeDeployments(data.accounts, context),
    [data.accounts, context],
  );
  const items = useMemo(
    () =>
      scopedAccounts.filter(
        (s) =>
          (filter === "all" || s.account.service === filter) &&
          (!issues || isIssue(s)) &&
          `${s.account.label} ${s.rows?.map((r) => r.name).join(" ")}`
            .toLowerCase()
            .includes(search.toLowerCase()),
      ),
    [scopedAccounts, filter, issues, search],
  );
  const refreshAll = async () => {
    const gen = generation.current;
    setBatch(true);
    setError("");
    const queue = [...items];
    const worker = async () => {
      while (gen === generation.current) {
        const next = queue.shift();
        if (next === undefined) break;
        await refresh(next);
      }
    };
    await Promise.all([worker(), worker()]);
    if (gen === generation.current) setBatch(false);
  };
  return (
    <section className="deployment-dashboard" aria-label="배포 상황판">
      <header className="deployment-heading">
        <div>
          <h2>배포 상황판</h2>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={!usable || loading || busy.size > 0 || batch}
          onClick={() => void refreshAll()}
        >
          <RefreshCw size={14} className={batch ? "deployment-spin" : ""} />
          {batch ? "조회 중" : "전체 새로고침"}
        </Button>
      </header>
      {!usable ? (
        <p className="deployment-empty">Mac 티투이 앱에서 저장된 배포 계정을 조회할 수 있어요.</p>
      ) : (
        <>
          <Counts items={scopedAccounts} />
          <div className="deployment-toolbar">
            <AppTabs
              className="deployment-tabs"
              value={filter}
              onValueChange={(v) => setFilter(v as typeof filter)}
              label="배포 서비스"
              items={(
                [
                  ["all", "전체"],
                  ["gcp", "GCP"],
                  ["github", "GitHub Actions"],
                  ["vercel", "Vercel"],
                  ["oci", "Oracle"],
                ] as const
              ).map(([id, label]) => ({ id, label }))}
            />
            <label className="deployment-search">
              <Search size={15} />
              <Input
                bare
                aria-label="배포 검색"
                placeholder="계정 또는 서비스 검색"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            <Checkbox
              className="deployment-check"
              checked={issues}
              onChange={(on) => setIssues(on)}
            >
              확인 필요만
            </Checkbox>
          </div>
          {error && (
            <p role="alert" className="deployment-error">
              {error}
            </p>
          )}
          {loading && <output>저장된 상태를 불러오는 중…</output>}
          {active && !detail && usable && org !== "all" && (
            <ServerDeployment key={org} org={org} canExecute={canExecute} />
          )}
          {detail ? (
            <div className="deployment-detail">
              <div className="deployment-detail-heading">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    detailTarget.current = "";
                    setDetail(null);
                  }}
                >
                  <ArrowLeft size={14} />
                  목록
                </Button>
                <strong>{detail.target}</strong>
                {detail.account.service !== "github" && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label="프로젝트 상태 새로고침"
                    disabled={busy.has(`${detail.account.id}:${detail.target}`)}
                    onClick={() => void refresh(detail, detail.target)}
                  >
                    <RefreshCw size={15} />
                  </Button>
                )}
              </div>
              {busy.has(`${detail.account.id}:${detail.target}`) && (
                <output>서비스·작업·VM 조회 중…</output>
              )}
              {detail.account.service === "github" ? (
                <GitHubActions
                  canExecute={canExecute}
                  key={`${org}:${detail.account.id}:${detail.target}`}
                  org={org}
                  accountId={detail.account.id}
                  repo={detail.target}
                />
              ) : (
                <>
                  <SnapshotBody snapshot={detail} />
                  <CloudBuildApprovals
                    canExecute={canExecute}
                    key={`${org}:${detail.account.id}:${detail.target}`}
                    org={org}
                    accountId={detail.account.id}
                    project={detail.target}
                  />
                </>
              )}
            </div>
          ) : (
            <div className="deployment-accounts">
              {items.map((s) => (
                <section key={s.account.id} className="deployment-account">
                  <header>
                    <div>
                      <h3>{s.account.label}</h3>
                      {s.account.org !== org && (
                        <small>{organizationName(s.account.org, orgs)}</small>
                      )}
                    </div>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`${s.account.label} 새로고침`}
                      disabled={busy.has(`${s.account.id}:`)}
                      onClick={() => void refresh(s)}
                    >
                      <RefreshCw
                        size={15}
                        className={busy.has(`${s.account.id}:`) ? "deployment-spin" : ""}
                      />
                    </Button>
                  </header>
                  {busy.has(`${s.account.id}:`) && <output>조회 중…</output>}
                  {!context && s.account.service === "github" && (
                    <form
                      className="build-region"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const value = new FormData(e.currentTarget).get("repo");
                        if (typeof value === "string" && value.trim())
                          void project(s, value.trim());
                      }}
                    >
                      <label>
                        저장소 직접 열기
                        <Input
                          name="repo"
                          aria-label={`${s.account.label} 저장소 주소`}
                          placeholder="owner/repository"
                          required
                        />
                      </label>
                      <Button size="sm" variant="outline">
                        열기
                      </Button>
                    </form>
                  )}
                  <SnapshotBody snapshot={s} onProject={(id) => void project(s, id)} />
                  <ServerDeployments
                    key={`server:${org}:${s.account.id}`}
                    snapshot={s}
                    org={org}
                    canExecute={canExecute}
                  />
                  {!context && ["vercel", "oci"].includes(s.account.service) && (
                    <CloudReleaseDisclosure
                      key={`${org}:${s.account.id}`}
                      org={org}
                      accountId={s.account.id}
                      service={s.account.service}
                      canExecute={canExecute}
                    />
                  )}
                  {s.error && onAccounts && (
                    <Button variant="ghost" size="sm" onClick={onAccounts}>
                      계정·금고에서 연결 확인
                      <ChevronRight size={14} aria-hidden="true" />
                    </Button>
                  )}
                </section>
              ))}
            </div>
          )}
          {!loading && !data.accounts.length && (
            <div className="deployment-empty">
              <Cloud size={24} />
              <strong>배포 계정을 연결해 주세요</strong>
              <p>계정·금고의 GitHub·GCP·Oracle CLI 계정이나 Vercel 토큰을 사용해요.</p>
              {onAccounts && (
                <Button variant="outline" size="sm" onClick={onAccounts}>
                  계정·금고 열기
                </Button>
              )}
            </div>
          )}
          {!!data.accounts.length && !items.length && !detail && (
            <p className="deployment-empty">현재 대화와 연결된 배포 항목이 없어요.</p>
          )}
        </>
      )}
    </section>
  );
}
export function ScopedDeploymentDashboard({
  scope,
  active,
  onAccounts,
}: { scope: string; active: boolean; onAccounts: () => void }) {
  const [org = "", , projectId, sessionId] = scope.split(":");
  const { allProjects } = useWorkspaceProjects(org);
  const found = useSession(sessionId);
  const project = allProjects.find((p) => p.id === projectId);
  const session =
    found && found.kind !== "bot-chat" && allProjects.some((p) => p.id === found.projectId)
      ? found
      : undefined;
  const context = useMemo(() => ({ project, session }), [project, session]);
  return (
    <DeploymentDashboard org={org} active={active} onAccounts={onAccounts} context={context} />
  );
}

function latestDeployment(activities: { text: string; detail: string }[] | undefined) {
  for (const a of [...(activities || [])].reverse()) {
    if (!isDeploymentActivity(a.text)) continue;
    const shown = optionalSync(() => {
      const e = JSON.parse(a.detail);
      return e.event === "t2e-tool" ? (e.result?.ui?.deployments ?? e.result?.value) : null;
    }, null);
    if (shown) return shown as Snapshot | Overview | BuildQueue | ActionsData | ReleaseQueue;
  }
  return null;
}
export function DeploymentChatCard({
  session,
  canExecute = true,
  onOpen,
}: { session?: Session; canExecute?: boolean; onOpen?: () => void }) {
  const { open } = useWorkbench();
  const projects = useSyncedProjects();
  const context = { project: projects.find((p) => p.id === session?.projectId), session };
  const activities = session?.activities;
  const result = useMemo(() => latestDeployment(activities), [activities]);
  if (!result) return null;
  if ("kind" in result && result.kind === "cloud-releases")
    return (
      <CloudReleases
        key={`${result.org}:${result.account.id}`}
        org={result.org}
        accountId={result.account.id}
        service={result.account.service}
        canExecute={canExecute}
        context={context}
      />
    );
  if ("kind" in result && result.kind === "github-actions")
    return (
      <GitHubActions
        canExecute={canExecute}
        key={`${result.org}:${result.account.id}:${result.repo}`}
        org={result.org}
        accountId={result.account.id}
        repo={result.repo}
        initial={result}
      />
    );
  if ("kind" in result && result.kind === "cloud-builds")
    return (
      <CloudBuildApprovals
        canExecute={canExecute}
        key={`${result.org}:${result.account.id}:${result.project}:${result.region}`}
        org={result.org}
        accountId={result.account.id}
        project={result.project}
        initial={result}
      />
    );
  const deployment = result as Snapshot | Overview;
  const items = scopeDeployments(
    "accounts" in deployment ? deployment.accounts : [deployment],
    context,
  );
  if (!items.length) return null;
  return (
    <aside className="deployment-chat" aria-label="채팅 배포 상황판">
      <header>
        <span>
          <Cloud size={17} />
          배포 상황
        </span>
        <Button size="sm" variant="ghost" onClick={() => (onOpen ? onOpen() : open("deployments"))}>
          상황판 열기
          <ChevronRight size={14} aria-hidden="true" />
        </Button>
      </header>
      <Counts items={items} />
      {items.slice(0, 3).map((s) => (
        <div key={`${s.account.id}:${s.target}`} className="deployment-chat-account">
          <strong>
            {s.account.label}
            {s.target && ` · ${s.target}`}
          </strong>
          <SnapshotBody snapshot={s} compact />
          <ServerDeployments
            key={`server:${"org" in deployment ? deployment.org : s.account.org}:${s.account.id}`}
            snapshot={s}
            org={"org" in deployment ? deployment.org : s.account.org}
            canExecute={canExecute}
          />
        </div>
      ))}
      {items.length > 3 && (
        <p className="deployment-note">나머지 {items.length - 3}개 연결은 상황판에서 확인하세요.</p>
      )}
      <p className="deployment-note">최근 도구 조회 결과 · 실시간 모니터링이 아니에요.</p>
    </aside>
  );
}
