import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage, optionalSync } from "@/lib/error-text";
import { formatDateTime } from "@/lib/format";
import { workflowOptions } from "@/lib/github-action-options";
import type {
  GitHubActionReceipt,
  GitHubRun,
  GitHubWorkflowSchema,
  GitHubWorkflows,
  PreparedGitHubAction,
} from "@/lib/ipc.generated";
import { OrganizationName } from "@/lib/orgs";
import { currentText } from "@/lib/translation";
import { useDeploymentRefresh } from "@/lib/use-deployment-refresh";
import { call, nativeWorkspace } from "@/lib/workspace";
import { ArrowUpRight, GitBranch, Play, RefreshCw, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { DeploymentConfirmation, commitDeployment } from "./deployment-confirmation";
import {
  auditFailure,
  confirmations,
  consoleHost,
  desktopOnly,
  incomplete,
  labels,
  limits,
  loadError,
  manualRuns,
  noApprovals,
  noPermission,
  provider,
  readOnly,
  reviewAccess,
  targets,
  taskError,
  workflows,
} from "./github-actions-text-policy";
import { Button } from "./ui/button";
import { DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { StatusBadge, type StatusTone } from "./ui/status-badge";
import "./cloud-build-approvals.css";
import "./github-actions.css";
type Run = Omit<GitHubRun, "id" | "attempt"> & { id: number; attempt: number | null };
const workflowId = z.looseObject({ id: z.number() });
const env = z.looseObject({
  id: z.number(),
  name: z.string(),
  canApprove: z.boolean().nullable(),
  waitMinutes: z.number().nullable(),
});
type Env = z.infer<typeof env>;
const schemaPreview = z.looseObject({
  name: z.string(),
  ref: z.string(),
  sha: z.string(),
  url: z.string(),
});
const preview = z.looseObject({
  schema: schemaPreview.optional(),
  run: schemaPreview.omit({ ref: true }).extend({ branch: z.string() }).optional(),
  inputs: z.record(z.string(), z.unknown()).optional(),
  environment: z.looseObject({ id: z.number(), name: z.string() }).optional(),
});
type Prepared = Omit<PreparedGitHubAction, "preview"> & { preview: z.infer<typeof preview> };
type Outcome = GitHubActionReceipt;
type Schema = Omit<GitHubWorkflowSchema, "inputs"> & {
  inputs: (Omit<GitHubWorkflowSchema["inputs"][number], "options"> & {
    options: ReturnType<typeof workflowOptions>;
  })[];
};
export type ActionsData = Omit<
  GitHubWorkflows,
  "kind" | "runs" | "approvals" | "workflows" | "defaultBranch"
> & {
  kind: "github-actions";
  runs: Run[];
  approvals: { run: Run; environments: Env[] }[];
  workflows: (GitHubWorkflows["workflows"][number] & { id: number })[];
  defaultBranch: string;
};

function readRun(run: GitHubRun): Run {
  return {
    ...run,
    id: z.number().parse(run.id),
    attempt: z.number().nullable().parse(run.attempt),
  };
}
function readActions(data: GitHubWorkflows): ActionsData {
  return {
    ...data,
    kind: "github-actions",
    defaultBranch: z.string().nullable().parse(data.defaultBranch) || "",
    workflows: data.workflows.map((row) => ({ ...row, ...workflowId.parse(row) })),
    runs: data.runs.map(readRun),
    approvals: data.approvals.map((row) => ({
      run: readRun(row.run),
      environments: z.array(env).parse(row.environments),
    })),
  };
}

function Link({ url, children }: { url: string; children: React.ReactNode }) {
  let href = "";
  optionalSync(() => {
    const u = new URL(url);
    if (u.protocol === "https:" && u.hostname === consoleHost && !u.username && !u.password)
      href = u.href;
  });
  return href ? (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
      <ArrowUpRight size={13} />
    </a>
  ) : null;
}
const runTones: Record<string, StatusTone> = {
  success: "success",
  failure: "error",
  timed_out: "error",
  waiting: "warning",
  action_required: "warning",
  in_progress: "info",
  queued: "info",
  pending: "info",
  requested: "info",
};
function Status({ run }: { run: Pick<Run, "status" | "conclusion"> }) {
  const t = useText();
  const status = run.conclusion || run.status;
  return (
    <StatusBadge tone={runTones[status] ?? "neutral"}>{labels(t)[status] || status}</StatusBadge>
  );
}

function WorkflowInput({
  field,
  value,
  disabled,
  onChange,
}: {
  field: Schema["inputs"][number];
  value: unknown;
  disabled: boolean;
  onChange: (next: string | boolean | number) => void;
}) {
  const t = useText();
  if (field.type === "boolean")
    return (
      <Select
        label={field.name}
        value={String(value ?? false)}
        onValueChange={(next) => onChange(next === "true")}
        disabled={disabled}
        options={[
          { value: "false", label: t("No", "아니요") },
          { value: "true", label: t("Yes", "예") },
        ]}
      />
    );
  if (field.type === "choice")
    return (
      <Select
        label={field.name}
        value={String(value ?? "")}
        onValueChange={onChange}
        disabled={disabled}
        options={[
          { value: "", label: t("Choose an option", "선택해 주세요") },
          ...(field.options || []).map((option) => ({
            value: String(option),
            label: String(option),
          })),
        ]}
      />
    );
  const isNumber = field.type === "number";
  return (
    <Input
      aria-label={field.name}
      type={isNumber ? "number" : "text"}
      placeholder={
        field.type === "environment"
          ? t("{provider} environment name", "{provider} 환경 이름", { provider })
          : ""
      }
      value={String(value ?? "")}
      disabled={disabled}
      maxLength={2000}
      onChange={(e) => {
        const next = e.target.value;
        onChange(isNumber && next !== "" ? Number(next) : next);
      }}
    />
  );
}
export function GitHubActions({
  org,
  accountId,
  repo,
  initial,
  canExecute = true,
  preset,
}: {
  org: string;
  accountId: string;
  repo: string;
  initial?: ActionsData;
  canExecute?: boolean;
  preset?: { workflowId: number; reference: string; host: string; label: string };
}) {
  const t = useText();
  const usable = nativeWorkspace;
  const [data, setData] = useState<ActionsData | null>(initial || null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [workflow, setWorkflow] = useState("");
  const [reference, setReference] = useState("");
  const [schema, setSchema] = useState<Schema | null>(null);
  const [inputs, setInputs] = useState<Record<string, unknown>>({});
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const version = useRef(0);
  const lock = useRef(false);
  const schemaVersion = useRef(0);
  const [watchUntil, setWatchUntil] = useState(0);
  const [loadedAt, setLoadedAt] = useState(0);
  const fetchActions = useCallback(async () => {
    const gen = version.current;
    await attempt(
      async () => {
        const d = readActions(await call("github_actions_list", { org, accountId, repo }));
        if (gen === version.current) {
          setData(d);
          setReference((r) => r || d.defaultBranch);
        }
      },
      (e) => {
        if (gen === version.current) {
          setData(null);
          setError(errorMessage(e, taskError(currentText(), workflows)));
        }
      },
      () => {
        if (gen === version.current) {
          setBusy("");
          setLoadedAt(Date.now());
        }
      },
    );
  }, [org, accountId, repo]);
  const load = useCallback(async () => {
    if (!usable) return;
    setBusy("load");
    setError("");
    await fetchActions();
  }, [fetchActions, usable]);
  const presetWorkflow = preset ? String(preset.workflowId) : "";
  const presetReference = preset?.reference || "";
  const scope = `${org}\n${accountId}\n${repo}\n${presetWorkflow}\n${presetReference}`;
  const [scopeFor, setScopeFor] = useState<string | null>(null);
  if (scopeFor !== scope) {
    setScopeFor(scope);
    setData(null);
    setPrepared(null);
    setSchema(null);
    setWorkflow(presetWorkflow);
    setReference(presetReference);
    setInputs({});
    setOutcome(null);
    setWatchUntil(0);
    if (usable) {
      setBusy("load");
      setError("");
    }
  }
  const activeScope = useRef("");
  useEffect(() => {
    const counter = version;
    counter.current++;
    activeScope.current = scope;
    if (usable) void fetchActions();
    return () => {
      counter.current++;
    };
  }, [fetchActions, usable, scope]);
  const startedRun = outcome?.run;
  const trackedRun = startedRun
    ? data?.runs.find((r) => r.id === startedRun.id) || startedRun
    : null;
  const awaitingRun = !!outcome?.accepted && !trackedRun && loadedAt < watchUntil;
  const refreshing =
    usable &&
    !busy &&
    !prepared &&
    !error &&
    (awaitingRun ||
      !!data?.runs.some((r) =>
        ["queued", "in_progress", "waiting", "pending", "requested"].includes(r.status),
      ));
  useDeploymentRefresh(refreshing, load);
  const invalidate = () => {
    schemaVersion.current++;
    setSchema(null);
    setPrepared(null);
    setInputs({});
  };
  const getSchema = async () => {
    if (lock.current) return;
    lock.current = true;
    const gen = version.current;
    const sv = ++schemaVersion.current;
    setBusy("schema");
    setError("");
    setSchema(null);
    await attempt(
      async () => {
        const s = await call("github_actions_schema", {
          org,
          accountId,
          repo,
          workflowId: Number(workflow),
          reference,
        });
        if (gen === version.current && sv === schemaVersion.current) {
          setSchema({
            ...s,
            inputs: s.inputs.map((field) => ({
              ...field,
              options: workflowOptions(field.options),
            })),
          });
          setInputs(
            Object.fromEntries(
              s.inputs
                .filter((i) => i.default !== null || i.type === "boolean")
                .map((i) => [i.name, i.default ?? false]),
            ),
          );
        }
      },
      (e) => {
        if (gen === version.current) setError(errorMessage(e, loadError(currentText(), workflows)));
      },
      () => {
        lock.current = false;
        if (gen === version.current) setBusy("");
      },
    );
  };
  const review = async (request: Record<string, unknown>) => {
    if (!canExecute || lock.current) return;
    lock.current = true;
    const gen = version.current;
    setBusy("prepare");
    setError("");
    setOutcome(null);
    await attempt(
      async () => {
        const p = await call("github_actions_prepare", {
          org,
          accountId,
          request: { repo, ...request },
        });
        if (gen === version.current) setPrepared({ ...p, preview: preview.parse(p.preview) });
      },
      (e) => {
        if (gen === version.current) setError(errorMessage(e, loadError(currentText(), workflows)));
      },
      () => {
        lock.current = false;
        if (gen === version.current) setBusy("");
      },
    );
  };
  const confirm = () => {
    if (!canExecute || !prepared) return;
    void commitDeployment({
      lock: lock,
      version,
      work: () => call("github_actions_commit", { org, accountId, ticket: prepared.ticket }),
      complete: (result) => {
        setOutcome(result);
        setWatchUntil(result.accepted ? Date.now() + 120000 : 0);
      },
      setWorking: (v) => setBusy(v ? "commit" : ""),
      close: () => setPrepared(null),
      report: setError,
      failure: taskError(t, workflows),
      reload: load,
    });
  };
  const action = prepared?.action;
  const confirmation =
    confirmations(t)[action === "dispatch" || action === "approved" ? action : "rejected"];
  const canLoadSchema = !!workflow && !!reference && !busy;
  const canReview = (environment: Env) => canExecute && !busy && environment.canApprove;
  const canDispatch = canExecute && !busy && schema?.canDispatch;
  return (
    <section
      className="github-actions build-approvals"
      aria-label={t("{workflows} deployments", "{workflows} 배포", { workflows })}
    >
      <header>
        <div>
          <h3>
            <GitBranch size={16} />
            {workflows}
          </h3>
          <p>
            {repo} · {data?.account.label || provider}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!usable || !!busy}
          onClick={() => void load()}
          aria-label={t("Refresh {workflows}", "{workflows} 새로고침", { workflows })}
        >
          <RefreshCw />
        </Button>
      </header>
      {!usable ? (
        <p className="build-approval-note">{desktopOnly(t)}</p>
      ) : (
        <>
          {!canExecute && <p className="build-approval-note">{readOnly(t)}</p>}
          {busy && (
            <output className="build-approval-note">
              {busy === "commit"
                ? t("Checking the result on {provider}…", "{provider} 처리 결과 확인 중…", {
                    provider,
                  })
                : t("Checking {provider}…", "{provider} 확인 중…", { provider })}
            </output>
          )}
          <ErrorLine>{error}</ErrorLine>
          {outcome && (
            <output
              data-block="div"
              className={`build-approval-outcome ${outcome.accepted ? "confirmed" : "unconfirmed"}`}
            >
              <p>{outcome.message}</p>
              <ErrorLine>{outcome.error}</ErrorLine>
              {!outcome.auditSaved && <p>{auditFailure(t, provider)}</p>}
              {trackedRun && <Status run={trackedRun} />}
              <Link url={outcome.url}>{t("View run history", "실행 기록 확인")}</Link>
            </output>
          )}
          {data && (
            <>
              <p className="build-approval-note">
                {t(
                  "Checked {date} · A run result does not guarantee that the service works.",
                  "{date} 확인 · 실행 결과는 서비스 정상 동작을 보장하지 않아요.",
                  { date: formatDateTime(data.checkedAt) },
                )}
              </p>
              <section className="github-action-section">
                <h4>
                  <Play size={14} />
                  {t("Run a workflow", "워크플로 실행")}
                </h4>
                <p className="build-approval-note">{manualRuns(t)}</p>
                <div className="github-action-form">
                  <label>
                    {t("Workflow", "워크플로")}
                    <Select
                      label={t("Deployment workflow", "배포 워크플로")}
                      disabled={!!busy || !!preset}
                      value={workflow}
                      onValueChange={(v) => {
                        setWorkflow(v);
                        invalidate();
                      }}
                      options={[
                        { value: "", label: t("Choose an option", "선택해 주세요") },
                        ...data.workflows.map((w) => ({
                          value: String(w.id),
                          label:
                            w.state !== "active"
                              ? t("{name} · Inactive", "{name} · 비활성", { name: w.name })
                              : w.name,
                          disabled: w.state !== "active",
                        })),
                      ]}
                    />
                  </label>
                  <label>
                    {t("Branch or tag", "브랜치·태그")}
                    <Input
                      aria-label={t("Branch or tag to run", "실행 브랜치 또는 태그")}
                      value={reference}
                      disabled={!!busy || !!preset}
                      onChange={(e) => {
                        setReference(e.target.value);
                        invalidate();
                      }}
                      maxLength={200}
                    />
                  </label>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!canLoadSchema}
                    onClick={() => void getSchema()}
                  >
                    {t("Run options", "실행 옵션")}
                  </Button>
                </div>
                {!data.workflows.length && (
                  <p className="build-approval-note">
                    {t("No workflows are registered.", "등록된 워크플로가 없어요.")}
                  </p>
                )}
                {schema && (
                  <div className="github-inputs">
                    <p className="build-approval-note">
                      {t("Workflow commit {sha}", "워크플로 기준 커밋 {sha}", {
                        sha: schema.sha.slice(0, 12),
                      })}{" "}
                      · <Link url={schema.url}>{t("Review workflow", "워크플로 확인")}</Link>
                    </p>
                    {schema.inputs.map((f) => (
                      // biome-ignore lint/a11y/noLabelWithoutControl: Render the input for the selected field type.
                      <label key={f.name}>
                        {f.description || f.name}
                        {f.required ? " *" : ""}
                        {f.description && <small>{f.name}</small>}
                        <WorkflowInput
                          field={f}
                          value={inputs[f.name]}
                          disabled={!!busy}
                          onChange={(value) => setInputs((v) => ({ ...v, [f.name]: value }))}
                        />
                      </label>
                    ))}
                    {!schema.canDispatch && (
                      <p className="build-approval-warning">{noPermission(t)}</p>
                    )}
                    <Button
                      size="sm"
                      disabled={!canDispatch}
                      onClick={() =>
                        void review({
                          action: "dispatch",
                          workflowId: schema.workflowId,
                          reference: schema.ref,
                          inputs,
                        })
                      }
                    >
                      <Play size={14} />
                      {t("Run", "실행하기")}
                    </Button>
                  </div>
                )}
              </section>
              <section className="github-action-section">
                <h4>
                  <ShieldCheck size={14} />
                  {t("Deployments waiting for approval", "배포 승인 대기")}
                </h4>
                {data.errors.map((e) => (
                  <ErrorLine key={e}>{e}</ErrorLine>
                ))}
                {!data.approvals.length && (
                  <p className="build-approval-note">
                    {data.errors.length ? incomplete(t) : noApprovals(t)}
                  </p>
                )}
                {data.approvals.map(({ run, environments }) => (
                  <div className="github-approval" key={run.id}>
                    <strong>
                      {run.name} · #{run.id}
                    </strong>
                    <p className="build-approval-note">
                      {run.branch} · {run.sha.slice(0, 12)} ·{" "}
                      {t("Attempt {attempt}", "시도 {attempt}", { attempt: String(run.attempt) })}
                    </p>
                    {environments.map((e) => (
                      <div className="github-environment" key={e.id}>
                        <div>
                          <strong>{e.name}</strong>
                          {!e.canApprove && <small>{reviewAccess(t)}</small>}
                        </div>
                        <div>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={!canReview(e)}
                            onClick={() =>
                              void review({
                                action: "rejected",
                                runId: run.id,
                                environmentId: e.id,
                              })
                            }
                          >
                            {t("Deny", "거절")}
                          </Button>
                          <Button
                            size="sm"
                            disabled={!canReview(e)}
                            onClick={() =>
                              void review({
                                action: "approved",
                                runId: run.id,
                                environmentId: e.id,
                              })
                            }
                          >
                            {t("Approve", "승인")}
                          </Button>
                        </div>
                      </div>
                    ))}
                    <Link url={run.url}>
                      {t("View on {provider}", "{provider}에서 확인", { provider })}
                    </Link>
                  </div>
                ))}
              </section>
              <section className="github-action-section">
                <h4>{t("Recent runs", "최근 실행")}</h4>
                {!data.runs.length && (
                  <p className="build-approval-note">{t("No runs yet.", "실행 기록이 없어요.")}</p>
                )}
                {data.runs.map((run) => (
                  <div className="github-run" key={run.id}>
                    <div>
                      <strong>{run.title || run.name}</strong>
                      <small>
                        {run.name} · {run.branch} · {run.sha.slice(0, 8)}
                      </small>
                    </div>
                    <div>
                      <Status run={run} />
                      <Link url={run.url}>#{run.id}</Link>
                    </div>
                  </div>
                ))}
              </section>
              {data.limited && <p className="build-approval-note">{limits(t, provider)}</p>}
            </>
          )}
        </>
      )}
      <DeploymentConfirmation
        expiresAt={prepared?.expiresAt}
        busy={busy === "commit"}
        disabled={!canExecute || !!busy}
        confirmLabel={busy === "commit" ? t("Working…", "처리 중…") : confirmation.confirm}
        countdown={(time) =>
          t("{time} to confirm · Sent only once", "{time} 안에 확인 · 한 번만 전송", { time })
        }
        keepCloseButton
        expiredLabel=""
        onCancel={() => setPrepared(null)}
        onConfirm={confirm}
      >
        <DialogHeader>
          <DialogTitle>{confirmation.title}</DialogTitle>
          <DialogDescription>{targets(t)}</DialogDescription>
        </DialogHeader>
        {prepared && (
          <>
            <p className="build-approval-note">
              <OrganizationName id={prepared.org} /> · {prepared.account.label}
              <br />
              {prepared.account.identity}
            </p>
            <dl className="build-approval-details">
              {preset && (
                <div>
                  <dt>{t("Connection", "연결 대상")}</dt>
                  <dd>
                    {preset.host} · {preset.label}
                  </dd>
                </div>
              )}
              <div>
                <dt>{t("Repository", "저장소")}</dt>
                <dd>{prepared.repo}</dd>
              </div>
              <div>
                <dt>{t("Workflow", "워크플로")}</dt>
                <dd>{prepared.preview.schema?.name || prepared.preview.run?.name}</dd>
              </div>
              <div>
                <dt>{t("Branch or tag", "브랜치·태그")}</dt>
                <dd>{prepared.preview.schema?.ref || prepared.preview.run?.branch}</dd>
              </div>
              <div>
                <dt>{t("Run commit", "실행 기준 커밋")}</dt>
                <dd>{prepared.preview.schema?.sha || prepared.preview.run?.sha}</dd>
              </div>
              {prepared.preview.environment && (
                <div>
                  <dt>{t("Environment", "환경")}</dt>
                  <dd>{prepared.preview.environment.name}</dd>
                </div>
              )}
              {Object.entries(prepared.preview.inputs || {}).map(([k, v]) => (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{String(v)}</dd>
                </div>
              ))}
            </dl>
            <Link url={prepared.preview.schema?.url || prepared.preview.run?.url || ""}>
              {t("Review on {provider}", "{provider}에서 내용 확인", { provider })}
            </Link>
          </>
        )}
      </DeploymentConfirmation>
    </section>
  );
}
