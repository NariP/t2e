import { attempt } from "@/lib/attempt";
import { errorMessage, optionalSync } from "@/lib/error-text";
import { OrganizationName } from "@/lib/orgs";
import { useDeploymentRefresh } from "@/lib/use-deployment-refresh";
import { useNow } from "@/lib/use-now";
import { call, nativeWorkspace } from "@/lib/workspace";
import { ArrowUpRight, GitBranch, Play, RefreshCw, ShieldCheck } from "lucide-react";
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
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { StatusBadge, type StatusTone } from "./ui/status-badge";
import "./cloud-build-approvals.css";
import "./github-actions.css";
type Run = {
  id: number;
  name: string;
  title: string;
  status: string;
  conclusion: string;
  branch: string;
  sha: string;
  attempt: number;
  event: string;
  updatedAt: string;
  url: string;
};
type Env = { id: number; name: string; canApprove: boolean; waitMinutes: number };
export type ActionsData = {
  kind: "github-actions";
  org: string;
  account: { id: string; label: string; identity: string };
  repo: string;
  defaultBranch: string;
  canDispatch: boolean;
  workflows: { id: number; name: string; path: string; state: string }[];
  runs: Run[];
  approvals: { run: Run; environments: Env[] }[];
  errors: string[];
  checkedAt: string;
  limited: boolean;
};
type Schema = {
  workflowId: number;
  name: string;
  path: string;
  ref: string;
  sha: string;
  url: string;
  canDispatch: boolean;
  inputs: {
    name: string;
    description: string;
    type: string;
    required: boolean;
    default: unknown;
    options?: string[] | null;
  }[];
};
type Prepared = {
  ticket: string;
  expiresAt: number;
  org: string;
  repo: string;
  action: string;
  account: ActionsData["account"];
  preview: {
    schema?: Schema;
    inputs?: Record<string, unknown>;
    run?: Run;
    environment?: { id: number; name: string };
  };
};
type Outcome = {
  accepted: boolean;
  message: string;
  error?: string | null;
  url: string;
  run: Run | null;
  auditSaved: boolean;
};
const labels: Record<string, string> = {
  queued: "대기",
  in_progress: "실행 중",
  waiting: "승인·조건 대기",
  pending: "대기",
  requested: "요청됨",
  completed: "완료",
  success: "성공",
  failure: "실패",
  cancelled: "취소",
  timed_out: "시간 초과",
  skipped: "건너뜀",
  neutral: "중립",
  action_required: "확인 필요",
};
function Link({ url, children }: { url: string; children: React.ReactNode }) {
  let href = "";
  optionalSync(() => {
    const u = new URL(url);
    if (u.protocol === "https:" && u.hostname === "github.com" && !u.username && !u.password)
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
function Status({ run }: { run: Run }) {
  const status = run.conclusion || run.status;
  return <StatusBadge tone={runTones[status] ?? "neutral"}>{labels[status] || status}</StatusBadge>;
}
const confirmations: Record<
  "dispatch" | "approved" | "rejected",
  { title: string; confirm: string }
> = {
  dispatch: { title: "이 워크플로를 실행할까요?", confirm: "확인하고 실행" },
  approved: { title: "이 배포를 승인할까요?", confirm: "확인하고 승인" },
  rejected: { title: "이 배포를 거절할까요?", confirm: "확인하고 거절" },
};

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
  if (field.type === "boolean")
    return (
      <Select
        label={field.name}
        value={String(value ?? false)}
        onValueChange={(next) => onChange(next === "true")}
        disabled={disabled}
        options={[
          { value: "false", label: "아니요" },
          { value: "true", label: "예" },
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
          { value: "", label: "선택해 주세요" },
          ...(field.options || []).map((option) => ({ value: option, label: option })),
        ]}
      />
    );
  const isNumber = field.type === "number";
  return (
    <Input
      aria-label={field.name}
      type={isNumber ? "number" : "text"}
      placeholder={field.type === "environment" ? "GitHub 환경 이름" : ""}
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
        const d = await call<ActionsData>("github_actions_list", { org, accountId, repo });
        if (gen === version.current) {
          setData(d);
          setReference((r) => r || d.defaultBranch);
        }
      },
      (e) => {
        if (gen === version.current) {
          setData(null);
          setError(errorMessage(e, "GitHub Actions 작업을 마치지 못했어요."));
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
  const clock = useNow(1000, !!prepared);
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
        const s = await call<Schema>("github_actions_schema", {
          org,
          accountId,
          repo,
          workflowId: Number(workflow),
          reference,
        });
        if (gen === version.current && sv === schemaVersion.current) {
          setSchema(s);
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
        if (gen === version.current)
          setError(errorMessage(e, "GitHub Actions 정보를 불러오지 못했어요."));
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
        const p = await call<Prepared>("github_actions_prepare", {
          org,
          accountId,
          request: { repo, ...request },
        });
        if (gen === version.current) setPrepared(p);
      },
      (e) => {
        if (gen === version.current)
          setError(errorMessage(e, "GitHub Actions 정보를 불러오지 못했어요."));
      },
      () => {
        lock.current = false;
        if (gen === version.current) setBusy("");
      },
    );
  };
  const confirm = async () => {
    if (!canExecute || !prepared || lock.current) return;
    lock.current = true;
    const gen = version.current;
    setBusy("commit");
    setError("");
    await attempt(
      async () => {
        const o = await call<Outcome>("github_actions_commit", {
          org,
          accountId,
          ticket: prepared.ticket,
        });
        if (gen === version.current) {
          setOutcome(o);
          setWatchUntil(o.accepted ? Date.now() + 120000 : 0);
          setPrepared(null);
          await load();
        }
      },
      async (e) => {
        if (gen === version.current) {
          setPrepared(null);
          await load();
          setError(errorMessage(e, "GitHub Actions 작업을 마치지 못했어요."));
        }
      },
      () => {
        lock.current = false;
        if (gen === version.current) setBusy("");
      },
    );
  };
  const remaining = prepared ? Math.max(0, Math.ceil((prepared.expiresAt - clock) / 1000)) : 0;
  const action = prepared?.action;
  const confirmation =
    confirmations[action === "dispatch" || action === "approved" ? action : "rejected"];
  const canLoadSchema = !!workflow && !!reference && !busy;
  const canReview = (environment: Env) => canExecute && !busy && environment.canApprove;
  const canConfirm = canExecute && !!remaining && !busy;
  const canDispatch = canExecute && !busy && schema?.canDispatch;
  return (
    <section className="github-actions build-approvals" aria-label="GitHub Actions 배포">
      <header>
        <div>
          <h3>
            <GitBranch size={16} />
            GitHub Actions
          </h3>
          <p>
            {repo} · {data?.account.label || "GitHub"}
          </p>
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!usable || !!busy}
          onClick={() => void load()}
          aria-label="GitHub Actions 새로고침"
        >
          <RefreshCw size={15} />
        </Button>
      </header>
      {!usable ? (
        <p className="build-approval-note">실행·승인은 Mac 티투이 확인창에서 처리할 수 있어요.</p>
      ) : (
        <>
          {!canExecute && (
            <p className="build-approval-note">
              이 기기는 조회 전용이에요. 실행·승인은 실행 권한이 있는 연결에서 할 수 있어요.
            </p>
          )}
          {busy && (
            <output className="build-approval-note">
              {busy === "commit" ? "GitHub 처리 결과 확인 중…" : "GitHub 확인 중…"}
            </output>
          )}
          {error && (
            <p role="alert" className="build-approval-error">
              {error}
            </p>
          )}
          {outcome && (
            <output
              data-block="div"
              className={`build-approval-outcome ${outcome.accepted ? "confirmed" : "unconfirmed"}`}
            >
              <p>{outcome.message}</p>
              {outcome.error && <p>{outcome.error}</p>}
              {!outcome.auditSaved && (
                <p>결과 기록 저장 실패 — 다시 전송하지 말고 GitHub에서 확인하세요.</p>
              )}
              {trackedRun && <Status run={trackedRun} />}
              <Link url={outcome.url}>실행 기록 확인</Link>
            </output>
          )}
          {data && (
            <>
              <p className="build-approval-note">
                {new Date(data.checkedAt).toLocaleString("ko-KR")} 확인 · 실행 결과는 서비스 정상
                동작을 보장하지 않아요.
              </p>
              <section className="github-action-section">
                <h4>
                  <Play size={14} />
                  워크플로 실행
                </h4>
                <p className="build-approval-note">
                  수동 실행을 지원하는 설정만 사용할 수 있어요. 입력값에 비밀번호나 API 키를 넣지
                  마세요.
                </p>
                <div className="github-action-form">
                  <label>
                    워크플로
                    <Select
                      label="배포 워크플로"
                      disabled={!!busy || !!preset}
                      value={workflow}
                      onValueChange={(v) => {
                        setWorkflow(v);
                        invalidate();
                      }}
                      options={[
                        { value: "", label: "선택해 주세요" },
                        ...data.workflows.map((w) => ({
                          value: String(w.id),
                          label: w.state !== "active" ? `${w.name} · 비활성` : w.name,
                          disabled: w.state !== "active",
                        })),
                      ]}
                    />
                  </label>
                  <label>
                    브랜치·태그
                    <Input
                      aria-label="실행 브랜치 또는 태그"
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
                    실행 옵션
                  </Button>
                </div>
                {!data.workflows.length && (
                  <p className="build-approval-note">등록된 워크플로가 없어요.</p>
                )}
                {schema && (
                  <div className="github-inputs">
                    <p className="build-approval-note">
                      워크플로 기준 커밋 {schema.sha.slice(0, 12)} ·{" "}
                      <Link url={schema.url}>워크플로 확인</Link>
                    </p>
                    {schema.inputs.map((f) => (
                      // biome-ignore lint/a11y/noLabelWithoutControl: 입력 부품이 조건식 안에 있다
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
                      <p className="build-approval-warning">저장소 실행 권한이 없어요.</p>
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
                      실행하기
                    </Button>
                  </div>
                )}
              </section>
              <section className="github-action-section">
                <h4>
                  <ShieldCheck size={14} />
                  배포 승인 대기
                </h4>
                {data.errors.map((e) => (
                  <p key={e} className="build-approval-error">
                    {e}
                  </p>
                ))}
                {!data.approvals.length && (
                  <p className="build-approval-note">
                    {data.errors.length
                      ? "일부 승인 상태를 확인하지 못했어요."
                      : "조회한 범위에 승인 대기 환경이 없어요."}
                  </p>
                )}
                {data.approvals.map(({ run, environments }) => (
                  <div className="github-approval" key={run.id}>
                    <strong>
                      {run.name} · #{run.id}
                    </strong>
                    <p className="build-approval-note">
                      {run.branch} · {run.sha.slice(0, 12)} · 시도 {run.attempt}
                    </p>
                    {environments.map((e) => (
                      <div className="github-environment" key={e.id}>
                        <div>
                          <strong>{e.name}</strong>
                          {!e.canApprove && <small>승인 권한 또는 대기 조건 확인 필요</small>}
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
                            거절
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
                            승인
                          </Button>
                        </div>
                      </div>
                    ))}
                    <Link url={run.url}>GitHub에서 확인</Link>
                  </div>
                ))}
              </section>
              <section className="github-action-section">
                <h4>최근 실행</h4>
                {!data.runs.length && <p className="build-approval-note">실행 기록이 없어요.</p>}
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
              {data.limited && (
                <p className="build-approval-note">
                  워크플로 최대 100개, 최근 실행·승인 대기 실행은 각각 20개예요. 나머지는 GitHub에서
                  확인하세요.
                </p>
              )}
            </>
          )}
        </>
      )}
      <Dialog
        open={!!prepared}
        onOpenChange={(v) => {
          if (!v && busy !== "commit") setPrepared(null);
        }}
      >
        <DialogContent
          className="build-approval-dialog"
          onEscapeKeyDown={(e) => {
            if (busy === "commit") e.preventDefault();
          }}
          onInteractOutside={(e) => {
            if (busy === "commit") e.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>{confirmation.title}</DialogTitle>
            <DialogDescription>
              실제 배포 대상은 워크플로와 입력값이 결정해요. 실행하면 변경과 비용이 발생할 수
              있어요.
            </DialogDescription>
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
                    <dt>연결 대상</dt>
                    <dd>
                      {preset.host} · {preset.label}
                    </dd>
                  </div>
                )}
                <div>
                  <dt>저장소</dt>
                  <dd>{prepared.repo}</dd>
                </div>
                <div>
                  <dt>워크플로</dt>
                  <dd>{prepared.preview.schema?.name || prepared.preview.run?.name}</dd>
                </div>
                <div>
                  <dt>브랜치·태그</dt>
                  <dd>{prepared.preview.schema?.ref || prepared.preview.run?.branch}</dd>
                </div>
                <div>
                  <dt>실행 기준 커밋</dt>
                  <dd>{prepared.preview.schema?.sha || prepared.preview.run?.sha}</dd>
                </div>
                {prepared.preview.environment && (
                  <div>
                    <dt>환경</dt>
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
                GitHub에서 내용 확인
              </Link>
              <p className="build-approval-note">
                {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, "0")} 안에 확인 ·
                한 번만 전송
              </p>
            </>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy === "commit"}
              onClick={() => setPrepared(null)}
            >
              취소
            </Button>
            <Button disabled={!canConfirm} onClick={() => void confirm()}>
              {busy === "commit" ? "처리 중…" : confirmation.confirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
