import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { useSession, useSyncedProjects } from "@/lib/bots";
import { isDeploymentActivity } from "@/lib/deployment-activity";
import { type DeploymentContext, scopeDeployments } from "@/lib/deployment-scope";
import { errorMessage, optionalSync } from "@/lib/error-text";
import { organizationName, useOrganizations } from "@/lib/orgs";
import { signals } from "@/lib/signals";
import { currentText } from "@/lib/translation";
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
import {
  type DeploymentLink,
  type Overview,
  type Resource,
  type Snapshot,
  moreInDashboard,
  readSnapshot,
} from "./deployment-dashboard-policy";
import {
  healthTones,
  isIssue,
  lastAttempt,
  lastSuccess,
  overviewError,
} from "./deployment-dashboard-text-policy";
import {
  emptyChat,
  emptySnapshotMessage,
  lastResults,
  partialList,
  providers,
  savedAccounts,
  states,
  when,
} from "./deployment-dashboard-text-policy";

import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Input } from "./ui/input";
import { StatusBadge } from "./ui/status-badge";
import { AppTabs } from "./ui/tabs";
import { useWorkbench } from "./workbench";
import "./deployment-dashboard.css";
import { type BuildQueue, CloudBuildApprovals } from "./cloud-build-approvals";
import { CloudReleaseDisclosure, CloudReleases, type ReleaseQueue } from "./cloud-releases";
import { type ActionsData, GitHubActions } from "./github-actions";
import { ServerDeployment } from "./server-deployment";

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
const kinds = (t: Text): Record<string, string> => ({
  repository: t("Repository", "저장소"),
  project: t("Project", "프로젝트"),
  services: "Cloud Run",
  jobs: t("Cloud Run jobs", "Cloud Run 작업"),
  instances: "Compute VM",
  instance: "Compute VM",
  deployment: t("Deployment", "배포"),
});
function State({ row }: { row: Resource }) {
  const t = useText();
  return (
    <StatusBadge tone={healthTones[row.health] ?? "neutral"}>
      {states(t)[row.state] || row.state || t("Needs attention", "확인 필요")}
    </StatusBadge>
  );
}
function Counts({ items }: { items: Snapshot[] }) {
  const t = useText();
  const resources = items
    .flatMap((s) => s.rows || [])
    .filter((r) => !["project", "repository"].includes(r.kind));
  return (
    <div className="deployment-counts">
      <span>
        <b>{items.length}</b> {t("Connections", "연결")}
      </span>
      <span>
        <b>{resources.length}</b> {t("Items found", "조회된 항목")}
      </span>
      <span className={items.some(isIssue) ? "attention" : ""}>
        <b>{items.filter(isIssue).length}</b> {t("Needs attention", "확인 필요")}
      </span>
    </div>
  );
}
function Rows({
  snapshot,
  compact = false,
  onProject,
}: { snapshot: Snapshot; compact?: boolean; onProject?: (id: string) => void }) {
  const t = useText();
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
                {kinds(t)[r.kind] || r.kind}
                {r.region && ` · ${r.region}`}
              </span>
              {r.detail && !["project", "repository"].includes(r.kind) && <small>{r.detail}</small>}
            </div>
            <div className="deployment-row-end">
              <State row={r} />
              {r.updatedAt && <time dateTime={r.updatedAt}>{when(t, r.updatedAt)}</time>}
              {safeConsole(r.url) && (
                <ChatLink
                  href={safeConsole(r.url)}
                  title={t("Open the console for {name}", "{name} 콘솔 열기", { name: r.name })}
                >
                  <ArrowUpRight size={15} />
                </ChatLink>
              )}
            </div>
          </div>
        ))}
      </div>
      {rows.length > visible.length && (
        <Button variant="ghost" size="sm" onClick={() => setExpanded(true)}>
          {t("Show more · {count}", "더 보기 · {count}개", { count: rows.length - visible.length })}
        </Button>
      )}
      {expanded && rows.length > limit && (
        <Button variant="ghost" size="sm" onClick={() => setExpanded(false)}>
          {t("Collapse", "접기")}
        </Button>
      )}
      {!rows.length && <p className="deployment-empty">{emptySnapshotMessage(t, snapshot)}</p>}
    </>
  );
}
function SnapshotBody({
  snapshot,
  onProject,
  compact = false,
}: { snapshot: Snapshot; onProject?: (id: string) => void; compact?: boolean }) {
  const t = useText();
  const clock = useNow(60000);
  const stale =
    snapshot.stale ||
    !snapshot.checkedAt ||
    clock - new Date(snapshot.checkedAt).getTime() > 300000;
  return (
    <>
      <div className="deployment-freshness">
        <time>{lastSuccess(t, snapshot.checkedAt)}</time>
        {stale && (
          <StatusBadge tone="warning">{t("Check for updates", "최신 확인 필요")}</StatusBadge>
        )}
        {snapshot.error && snapshot.checkedAt && (
          <StatusBadge>{t("Previous results", "이전 조회 결과")}</StatusBadge>
        )}
      </div>
      {snapshot.error && (
        <ErrorLine>
          <TriangleAlert size={15} />
          <span>
            {snapshot.error}
            {snapshot.attemptedAt && <small>{lastAttempt(t, snapshot.attemptedAt)}</small>}
          </span>
        </ErrorLine>
      )}
      <Rows snapshot={snapshot} onProject={onProject} compact={compact} />
      {snapshot.groups
        ?.filter((g) => g.error)
        .map((g) => (
          <ErrorLine key={g.kind}>
            <TriangleAlert size={14} />
            <span>
              {kinds(t)[g.kind] || g.kind}: {g.error}
            </span>
          </ErrorLine>
        ))}
      {snapshot.note && (
        <details className="deployment-explanation">
          <summary>{t("Scope", "조회 범위")}</summary>
          <p>{snapshot.note}</p>
        </details>
      )}
      {(snapshot.limited || snapshot.groups?.some((g) => g.limited)) && (
        <p className="deployment-note">{partialList(t)}</p>
      )}
    </>
  );
}
function ServerDeployments({
  snapshot,
  org,
  canExecute,
}: { snapshot: Snapshot; org: string; canExecute: boolean }) {
  const t = useText();
  const [opened, setOpened] = useState("");
  if (!snapshot.deploymentLinks?.length) return null;
  function renderDeploymentAction(target: DeploymentLink) {
    if (target.github) {
      const isOpen = opened === target.id;
      return (
        <Button
          size="sm"
          variant="outline"
          aria-expanded={isOpen}
          onClick={() => setOpened(isOpen ? "" : target.id)}
        >
          {isOpen ? t("Collapse", "접기") : t("Deploy and approve", "배포·승인")}
        </Button>
      );
    }
    if (!target.server)
      return <span className="deployment-note">{t("Not connected", "연결 안 됨")}</span>;
    return (
      <ServerDeployment
        key={`${org}:${target.id}`}
        org={org}
        accountId={snapshot.account.id}
        target={target.server}
        label={target.label}
        canExecute={canExecute}
      />
    );
  }
  return (
    <div className="server-deployments">
      <h4>{t("Deploy server apps", "서버 앱 배포")}</h4>
      {snapshot.deploymentLinks.map((target) => (
        <section key={target.id} className="server-deployment">
          <header>
            <div>
              <strong>{target.label}</strong>
              <small>
                {target.host}
                {target.github && ` · ${target.github.reference}`}
              </small>
            </div>
            {renderDeploymentAction(target)}
          </header>
          <details className="deployment-explanation">
            <summary>{t("Deployment method", "배포 방식")}</summary>
            <p>{target.note}</p>
          </details>
          {opened === target.id && target.github && (
            <GitHubActions
              key={`${org}:${target.id}`}
              org={org}
              accountId={target.github.accountId}
              repo={target.github.repo}
              preset={{
                workflowId: target.github.workflowId,
                reference: target.github.reference,
                host: target.host,
                label: target.label,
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
  const t = useText();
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
        const v = await call("deployment_dashboard", {
          org,
          accountId: null,
          target: null,
          refresh: false,
        });
        if (gen === generation.current) {
          setData({ ...v, accounts: v.accounts.map(readSnapshot) });
          setError("");
        }
      },
      (e) => {
        if (gen === generation.current) setError(errorMessage(e, overviewError(currentText())));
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
        const result = readSnapshot(
          await call("deployment_dashboard", {
            org,
            accountId: s.account.id,
            target,
            refresh: true,
          }),
        );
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
        if (gen === generation.current) setError(errorMessage(e, overviewError(currentText())));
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
      note: t("Checking the project status.", "프로젝트 상태를 조회하고 있어요."),
    };
    setDetail(empty);
    return await attempt(
      async () => {
        const cached = await call("deployment_dashboard", {
          org,
          accountId: s.account.id,
          target: id,
          refresh: false,
        });
        if (gen !== generation.current || detailTarget.current !== key) return;
        setDetail(readSnapshot(cached));
        await refresh(s, id);
      },
      (e) => {
        if (gen === generation.current) setError(errorMessage(e, overviewError(currentText())));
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
    <section
      className="deployment-dashboard"
      aria-label={t("Deployment dashboard", "배포 대시보드")}
    >
      <header className="deployment-heading">
        <div>
          <h2>{t("Deployment dashboard", "배포 대시보드")}</h2>
        </div>
        <Button
          variant="outline"
          size="sm"
          disabled={!usable || loading || busy.size > 0 || batch}
          onClick={() => void refreshAll()}
        >
          <RefreshCw size={14} className={batch ? "deployment-spin" : ""} />
          {batch ? t("Checking", "조회 중") : t("Refresh all", "전체 새로고침")}
        </Button>
      </header>
      {!usable ? (
        <p className="deployment-empty">{savedAccounts(t)}</p>
      ) : (
        <>
          <Counts items={scopedAccounts} />
          <div className="deployment-toolbar">
            <AppTabs
              className="deployment-tabs"
              value={filter}
              onValueChange={(v) => setFilter(v as typeof filter)}
              label={t("Deployment service", "배포 서비스")}
              items={(
                [
                  ["all", t("All", "전체")],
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
                aria-label={t("Search deployments", "배포 검색")}
                placeholder={t("Search accounts or services", "계정 또는 서비스 검색")}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </label>
            <Checkbox
              className="deployment-check"
              checked={issues}
              onChange={(on) => setIssues(on)}
            >
              {t("Needs attention only", "확인 필요만")}
            </Checkbox>
          </div>
          <ErrorLine>{error}</ErrorLine>
          {loading && <output>{t("Loading saved status…", "저장된 상태를 불러오는 중…")}</output>}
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
                  {t("List", "목록")}
                </Button>
                <strong>{detail.target}</strong>
                {detail.account.service !== "github" && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={t("Refresh project status", "프로젝트 상태 새로고침")}
                    disabled={busy.has(`${detail.account.id}:${detail.target}`)}
                    onClick={() => void refresh(detail, detail.target)}
                  >
                    <RefreshCw />
                  </Button>
                )}
              </div>
              {busy.has(`${detail.account.id}:${detail.target}`) && (
                <output>{t("Checking services, jobs and VMs…", "서비스·작업·VM 조회 중…")}</output>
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
                        <small>{organizationName(s.account.org, t, orgs)}</small>
                      )}
                    </div>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t("Refresh {account}", "{account} 새로고침", {
                        account: s.account.label,
                      })}
                      disabled={busy.has(`${s.account.id}:`)}
                      onClick={() => void refresh(s)}
                    >
                      <RefreshCw
                        className={busy.has(`${s.account.id}:`) ? "deployment-spin" : ""}
                      />
                    </Button>
                  </header>
                  {busy.has(`${s.account.id}:`) && <output>{t("Checking…", "조회 중…")}</output>}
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
                        {t("Open a repository directly", "저장소 직접 열기")}
                        <Input
                          name="repo"
                          aria-label={t(
                            "Repository address for {account}",
                            "{account} 저장소 주소",
                            { account: s.account.label },
                          )}
                          placeholder="owner/repository"
                          required
                        />
                      </label>
                      <Button size="sm" variant="outline">
                        {t("Open", "열기")}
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
                      {t("Check the connection in Accounts & Vault", "계정·금고에서 연결 확인")}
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
              <strong>{t("Connect a deployment account", "배포 계정을 연결해 주세요")}</strong>
              <p>{providers(t, "GitHub", "GCP", "Oracle", "Vercel")}</p>
              {onAccounts && (
                <Button variant="outline" size="sm" onClick={onAccounts}>
                  {t("Open Accounts & Vault", "계정·금고 열기")}
                </Button>
              )}
            </div>
          )}
          {!!data.accounts.length && !items.length && !detail && (
            <p className="deployment-empty">{emptyChat(t)}</p>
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
  const t = useText();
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
  const deployment = result;
  const items = scopeDeployments(
    "accounts" in deployment ? deployment.accounts : [deployment],
    context,
  );
  if (!items.length) return null;
  return (
    <aside
      className="deployment-chat"
      aria-label={t("Deployment dashboard in chat", "채팅 배포 대시보드")}
    >
      <header>
        <span>
          <Cloud size={17} />
          {t("Deployment status", "배포 상황")}
        </span>
        <Button size="sm" variant="ghost" onClick={() => (onOpen ? onOpen() : open("deployments"))}>
          {t("Open dashboard", "대시보드 열기")}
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
        <p className="deployment-note">{moreInDashboard(t, items.length - 3)}</p>
      )}
      <p className="deployment-note">{lastResults(t)}</p>
    </aside>
  );
}
