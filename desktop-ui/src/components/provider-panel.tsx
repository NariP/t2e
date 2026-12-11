import { attempt, attemptSync } from "@/lib/attempt";
import { type Connector, connectorVisible } from "@/lib/connector-spec";
import { errorMessage } from "@/lib/error-text";
import { useKept } from "@/lib/kept-state";
import { isShared, visibleIn } from "@/lib/orgs";
import { preferredProviderId } from "@/lib/provider-selection";
import { mutateRecord, readRecords, watchRecords } from "@/lib/records";
import { signals } from "@/lib/signals";
import { call, nativeWorkspace } from "@/lib/workspace";
import { convertFileSrc, isTauri } from "@tauri-apps/api/core";
import { useEffect, useEffectEvent, useState } from "react";
import builtin from "../../connectors/registry.json";
import { CreativeStudio, Studio } from "../features/creative/Studio";
import { CreativeLibrary } from "./creative-library";
import { GenerationInputs, type GenerationMedia } from "./generation-inputs";
import { MediaPreviewButton } from "./media-preview";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { FileButton } from "./ui/file-button";
import { Input, Textarea } from "./ui/input";
import { Select } from "./ui/select";
import { AppTabs } from "./ui/tabs";
import { useWorkbench } from "./workbench";
type Provider = {
  id: string;
  org: string;
  label: string;
  service: string;
  accountId: string;
  model: string;
  budget?: { dailyUsd: number; requestUsd: number } | null;
};
type Account = {
  id: string;
  org: string;
  label: string;
  service: string;
  kind: string;
  hasSecret: boolean;
  archived: boolean;
  identity: string;
  scope: string;
};
type Job = {
  localOutputs?: { url: string; path: string; size: number; sha256: string }[];
  storageErrors?: string[];
  id: string;
  providerId: string;
  org: string;
  taskId?: string;
  status: string;
  createdAt: string;
  prompt: string;
  url?: string;
  urls?: string[];
  outputs?: { url: string; kind: string }[];
  kind?: string;
  usage?: unknown;
  error?: string;
  pollError?: string;
  archived?: boolean;
};
const isVisible = (scope: string, org: string) => visibleIn(org, scope);
const stage = (j: Job) =>
  ["failed", "error", "cancelled", "canceled", "expired", "timeouted"].includes(
    (j.status || "").toLowerCase(),
  )
    ? "failed"
    : j.url ||
        j.urls?.length ||
        j.outputs?.length ||
        ["success", "succeeded", "completed", "finished"].includes((j.status || "").toLowerCase())
      ? "done"
      : ["unknown", "submitting"].includes(j.status) || !j.taskId
        ? "unknown"
        : "running";
const kinds: Record<string, string> = {
  video: "영상",
  audio: "음악",
  image: "이미지",
  comfyui: "ComfyUI 워크플로",
  text: "텍스트",
  decision: "판단",
};
export function ProviderPanel({
  org,
  onVault,
  mode = "settings",
}: { org: string; onVault: () => void; mode?: "settings" | "create" }) {
  const [options, setOptions] = useState<Record<string, unknown>>({});
  const [media, setMedia] = useState<GenerationMedia[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [catalog, setCatalog] = useState<Connector[]>(builtin as Connector[]);
  const [selected, setSelected] = useState("");
  const [draft, setDraft] = useState<Provider | null>(null);
  const [prompt, setPrompt] = useKept("create-draft", "");
  const [reference, setReference] = useState<string | null>(null);
  const [workflow, setWorkflow] = useState<unknown>(null);
  const [workflowName, setWorkflowName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const { open } = useWorkbench();
  const [seenOrg, setSeenOrg] = useState(org);
  if (seenOrg !== org) {
    setSeenOrg(org);
    setAccounts([]);
    setSelected("");
    setDraft(null);
    setReference(null);
    setWorkflow(null);
    setWorkflowName("");
    setError("");
  }
  const clearPrompt = useEffectEvent(() => setPrompt(""));
  const pick = useEffectEvent((p: Provider[], c: Connector[]) =>
    preferredProviderId(
      p.filter(
        (x) =>
          isVisible(org, x.org) &&
          (mode === "settings" || !!c.find((service) => service.id === x.service)?.api?.submit),
      ),
      org,
    ),
  );
  useEffect(() => {
    let live = true;
    clearPrompt();
    void Promise.all([
      readRecords<Provider[]>("providers", []),
      nativeWorkspace ? call<Account[]>("vault_accounts", { org }) : Promise.resolve([]),
      nativeWorkspace
        ? call<Connector[]>("connector_catalog")
        : Promise.resolve(builtin as Connector[]),
    ])
      .then(([p, a, c]) => {
        if (live) {
          setProviders(p);
          setAccounts(
            a.filter((x) => !x.archived && x.hasSecret && ["api-key", "password"].includes(x.kind)),
          );
          setCatalog(c);
          setSelected(pick(p, c));
        }
      })
      .catch((e) => {
        if (live) setError(errorMessage(e, "AI 연결 정보를 불러오지 못했어요."));
      });
    return () => {
      live = false;
    };
  }, [org]);
  const services = catalog.filter(
    (c) =>
      (c.api?.submit || (mode === "settings" && c.api?.kind === "decision")) &&
      connectorVisible(c, org),
  );
  const visible = providers
    .filter((p) => isVisible(org, p.org) && (mode === "settings" || p.service === "comfyui"))
    .sort((a, b) => Number(a.org !== org) - Number(b.org !== org));
  const provider = visible.find((p) => p.id === selected);
  const api = catalog.find((c) => c.id === provider?.service)?.api;
  const draftApi = catalog.find((c) => c.id === draft?.service)?.api;
  const matches = (a: Account, c: Connector | undefined) => {
    if (c?.api?.auth.type === "basic") {
      const api = c.api;
      return attemptSync(
        () =>
          a.kind === "password" &&
          a.service === "saved-password" &&
          a.identity === (api.auth as { username?: string }).username &&
          new URL(a.scope).origin === new URL(api.baseUrl).origin,
        () => false,
      );
    }
    return a.kind === "api-key" && a.service === c?.id;
  };
  const eligible = accounts.filter(
    (a) =>
      matches(
        a,
        catalog.find((c) => c.id === draft?.service),
      ) &&
      (a.org === (draft?.org || org) || isShared(a.org)),
  );
  const changeService = (service: string) => {
    const c = services.find((c) => c.id === service);
    if (draft)
      setDraft({
        ...draft,
        service,
        accountId:
          accounts.find((a) => matches(a, c) && (a.org === draft.org || isShared(a.org)))?.id || "",
        model: c?.api?.defaultModel || "",
      });
  };
  async function save() {
    if (!draft) return;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        setProviders(
          await call<Provider[]>("provider_save", {
            provider: draft,
            expected: providers.find((p) => p.id === draft.id) || null,
          }),
        );
        signals.recordsChange.send("providers");
        setSelected(draft.id);
        setDraft(null);
      },
      (e) => {
        setError(errorMessage(e, "AI 연결 설정을 바꾸지 못했어요."));
      },
      () => {
        setBusy(false);
      },
    );
  }
  const inputKey = `${selected}\n${org}`;
  const [seenInput, setSeenInput] = useState(inputKey);
  if (seenInput !== inputKey) {
    setSeenInput(inputKey);
    setOptions({});
    setMedia([]);
    setReference(null);
  }
  async function submit() {
    if (!window.confirm("선택한 워크플로를 이 Mac의 ComfyUI에서 실행할까요?")) return;
    setBusy(true);
    setError("");
    setResult("");
    await attempt(
      async () => {
        const job = await call<Job>("provider_submit", {
          org,
          providerId: selected,
          prompt,
          reference,
          workflow,
          options,
          media: media.map(({ role, url }) => ({ role, url })),
          requestId: crypto.randomUUID(),
        });
        setResult(
          job.status === "unknown"
            ? "접수 여부를 확인하지 못했어요. 크리에이티브에서 확인하세요."
            : "생성 요청을 보냈어요. 크리에이티브에서 진행 상태를 볼 수 있어요.",
        );
        signals.recordsChange.send("api-jobs");
      },
      (e) => {
        setError(errorMessage(e, "AI 연결 설정을 바꾸지 못했어요."));
      },
      () => {
        setBusy(false);
      },
    );
  }
  return (
    <div className="tool-pane">
      <h2>{mode === "settings" ? "AI 연결" : "생성 요청"}</h2>
      {mode === "create" &&
        (org === "all" ? <CreativeStudio /> : <Studio key={org} org={org} ko />)}
      {mode === "settings" && (
        <>
          <p>커넥터의 실행 방식과 금고 계정을 연결합니다. 키 원문은 이 설정에 저장되지 않아요.</p>
          <div className="tool-controls">
            <Button variant="outline" onClick={onVault}>
              키 관리
            </Button>
            <Button
              disabled={!nativeWorkspace || !services.length || org === "all"}
              onClick={() => {
                const c = services[0];
                if (!c) return;
                setDraft({
                  id: crypto.randomUUID(),
                  org,
                  label: "",
                  service: c.id,
                  accountId: accounts.find((a) => matches(a, c))?.id || "",
                  model: c.api?.defaultModel || "",
                });
              }}
            >
              연결 추가
            </Button>
            {provider && (
              <Button variant="ghost" onClick={() => setDraft(provider)}>
                수정
              </Button>
            )}
          </div>
        </>
      )}
      {(mode === "settings" || visible.length > 0) && (
        <Select
          label={mode === "create" ? "로컬 ComfyUI 연결" : "사용할 AI 연결"}
          value={selected}
          onValueChange={(v) => {
            setSelected(v);
            setReference(null);
            setWorkflow(null);
            setWorkflowName("");
            setResult("");
          }}
          options={visible.map((p) => ({ value: p.id, label: `${p.label} · ${p.org}` }))}
        />
      )}
      <Dialog
        open={!!draft}
        onOpenChange={(v) => {
          if (!v) setDraft(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>AI 연결 설정</DialogTitle>
            <DialogDescription>
              서비스 정의는 커넥터에서, 인증 정보는 금고에서 관리합니다.
            </DialogDescription>
          </DialogHeader>
          {draft && (
            <form
              className="workspace-form"
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
            >
              <label>
                연결 이름
                <Input
                  required
                  value={draft.label}
                  onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                />
              </label>
              <Select
                label="서비스"
                value={draft.service}
                onValueChange={changeService}
                options={services.map((c) => ({
                  value: c.id,
                  label: c.api ? `${c.name} · ${kinds[c.api.kind]}` : c.name,
                }))}
              />
              {draftApi?.auth.type !== "none" && (
                <>
                  <Select
                    label="연결 계정"
                    value={draft.accountId}
                    onValueChange={(id) => setDraft({ ...draft, accountId: id })}
                    options={eligible.map((a) => ({ value: a.id, label: `${a.label} · ${a.org}` }))}
                  />
                  {!eligible.length && <p>먼저 이 서비스의 인증 정보를 금고에 등록하세요.</p>}
                </>
              )}
              <label>
                모델 ID
                <Input
                  aria-label="API 모델 ID"
                  value={draft.model}
                  placeholder={draftApi?.defaultModel || "공급자의 모델 또는 엔드포인트 ID"}
                  onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                />
              </label>
              {draftApi?.kind !== "decision" && (
                <details className="generation-inputs">
                  <summary>생성 예산</summary>
                  <Checkbox
                    checked={!!draft.budget}
                    onChange={(on) =>
                      setDraft({ ...draft, budget: on ? { dailyUsd: 0, requestUsd: 0 } : null })
                    }
                  >
                    예상 비용으로 일일 생성 제한
                  </Checkbox>
                  {draft.budget && (
                    <>
                      <label>
                        일일 한도 (USD)
                        <Input
                          type="number"
                          min="0.01"
                          step="0.01"
                          required
                          value={draft.budget.dailyUsd || ""}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              budget: {
                                requestUsd: draft.budget?.requestUsd ?? 0,
                                dailyUsd: Number(e.target.value),
                              },
                            })
                          }
                        />
                      </label>
                      <label>
                        생성 1건당 예상 비용 (USD)
                        <Input
                          type="number"
                          min="0.001"
                          step="0.001"
                          required
                          value={draft.budget.requestUsd || ""}
                          onChange={(e) =>
                            setDraft({
                              ...draft,
                              budget: {
                                dailyUsd: draft.budget?.dailyUsd ?? 0,
                                requestUsd: Number(e.target.value),
                              },
                            })
                          }
                        />
                      </label>
                      <small>
                        입력한 예상 비용을 접수 시 예약합니다. 실제 청구 한도가 아니며 옵션별 비용은
                        공급자에서 확인하세요. 실패·접수 불명 요청도 중복 결제를 막기 위해 예약액을
                        유지해요. Mac 현지 날짜 기준입니다.
                      </small>
                    </>
                  )}
                </details>
              )}
              <small>요청 서버: {draftApi?.baseUrl}</small>
              {error && <p role="alert">{error}</p>}
              <Button
                disabled={
                  busy ||
                  !draft.label.trim() ||
                  (draftApi?.auth.type !== "none" && !draft.accountId)
                }
              >
                저장
              </Button>
            </form>
          )}
        </DialogContent>
      </Dialog>
      {mode === "create" && api?.kind === "comfyui" && (
        <>
          {provider?.budget && (
            <small>
              생성 1건 예상 ${provider.budget.requestUsd.toFixed(3)} · 일일 한도 $
              {provider.budget.dailyUsd.toFixed(2)}
            </small>
          )}
          <Textarea
            aria-label="생성 요청"
            placeholder="만들 결과물을 설명하세요"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
          />
          {api?.reference && !api.mediaRoles?.length && (
            <div className="tool-field">
              참조 이미지 (선택)
              <FileButton
                label="참조 이미지"
                accept="image/png,image/jpeg,image/webp"
                onFiles={([file]) => {
                  setReference(null);
                  if (!file) return;
                  if (file.size > 10 * 1024 * 1024) {
                    setError("참조 이미지는 10MB 이하로 선택하세요.");
                    return;
                  }
                  const reader = new FileReader();
                  reader.onload = () => setReference(String(reader.result));
                  reader.readAsDataURL(file);
                }}
              >
                {reference ? "다른 이미지 고르기" : "이미지 고르기"}
              </FileButton>
            </div>
          )}
          {api && (api.inputFields?.length || api.mediaRoles?.length) ? (
            <GenerationInputs
              key={selected}
              api={api}
              model={provider?.model || api.defaultModel}
              options={options}
              onOptions={setOptions}
              media={media}
              onMedia={setMedia}
            />
          ) : null}
          {api?.kind === "comfyui" && (
            <div className="tool-field">
              API 워크플로 JSON
              <FileButton
                label="API 워크플로 JSON"
                accept=".json,application/json"
                onFiles={async ([file]) => {
                  setWorkflow(null);
                  setWorkflowName("");
                  if (!file) return;
                  await attempt(
                    async () => {
                      if (file.size > 1_000_000) throw new Error("워크플로는 최대 1MB입니다.");
                      const json = JSON.parse(await file.text());
                      if (!json || typeof json !== "object" || Array.isArray(json) || json.nodes)
                        throw new Error("ComfyUI의 API 형식으로 내보내세요.");
                      setWorkflow(json);
                      setWorkflowName(file.name);
                      setError("");
                    },
                    (e) => {
                      setError(errorMessage(e, "AI 연결 설정을 바꾸지 못했어요."));
                    },
                  );
                }}
              >
                파일 고르기
              </FileButton>
              <small>{workflowName}</small>
            </div>
          )}
          <Button
            disabled={
              !nativeWorkspace ||
              !provider ||
              !api ||
              !prompt.trim() ||
              busy ||
              org === "all" ||
              (api.kind === "comfyui" && !workflow)
            }
            onClick={() => void submit()}
          >
            {busy ? "요청 중…" : `${kinds[api?.kind || "video"]} 생성`}
          </Button>
          <small>선택한 연결의 설정으로 실행하며 유료 API는 해당 계정에 비용이 발생합니다.</small>
          {result && <output>{result}</output>}
        </>
      )}
      {mode === "settings" && api?.kind === "comfyui" && (
        <>
          <Button
            variant="outline"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError("");
              setResult("");
              await attempt(
                async () => {
                  const v = await call<{ devices: string[] }>("provider_check", {
                    org: provider?.org ?? org,
                    providerId: selected,
                  });
                  setResult(`연결됐어요 · ${v.devices.join(", ") || "ComfyUI 서버"}`);
                },
                (e) => {
                  setError(errorMessage(e, "ComfyUI 연결을 확인하지 못했어요."));
                },
                () => {
                  setBusy(false);
                },
              );
            }}
          >
            연결 확인
          </Button>
          {result && <output>{result}</output>}
        </>
      )}
      {mode === "settings" &&
        (api?.kind === "decision" ? (
          <p>브라우저 작업의 다음 동작을 판단할 때 사용해요. 키와 모델은 이 연결에서 관리합니다.</p>
        ) : (
          <Button variant="ghost" onClick={() => open("create")}>
            생성 요청 열기
          </Button>
        ))}
      {error && !draft && <p role="alert">{error}</p>}
    </div>
  );
}
export function CreativePanel({ org }: { org: string }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [filter, setFilter] = useState("all");
  const [showArchived, setShowArchived] = useState(false);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let polling = false;
    async function load(poll = false) {
      if (polling) return;
      polling = true;
      await attempt(
        async () => {
          let rows = await readRecords<Job[]>("api-jobs", []);
          if (poll && nativeWorkspace) {
            for (const job of rows.filter(
              (j) => isVisible(org, j.org) && !j.archived && stage(j) === "running",
            )) {
              if (!live) break;
              await attempt(
                async () => {
                  await call("provider_status", { org: job.org, jobId: job.id });
                },
                (e) => {
                  if (live) setError(errorMessage(e, "AI 연결 정보를 불러오지 못했어요."));
                },
              );
            }
            rows = await readRecords<Job[]>("api-jobs", []);
          }
          const p = await readRecords<Provider[]>("providers", []);
          if (live) {
            setJobs(rows);
            setProviders(p);
            setReady(true);
          }
        },
        (e) => {
          if (live) setError(errorMessage(e, "AI 연결 정보를 불러오지 못했어요."));
        },
        () => {
          polling = false;
        },
      );
    }
    async function tick() {
      await load(true);
      if (live) timer = setTimeout(tick, 15000);
    }
    void tick();
    const unwatch = watchRecords("api-jobs", () => void load());
    return () => {
      live = false;
      clearTimeout(timer);
      unwatch();
    };
  }, [org]);
  const visible = jobs.filter((j) => isVisible(org, j.org) && !!j.archived === showArchived);
  const rows = visible
    .filter((j) => filter === "all" || stage(j) === filter)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  async function refresh(job: Job) {
    setBusy(job.id);
    setError("");
    await attempt(
      async () => {
        await call("provider_status", { org: job.org, jobId: job.id });
        setJobs(await readRecords<Job[]>("api-jobs", []));
      },
      (e) => {
        setError(errorMessage(e, "AI 연결 설정을 바꾸지 못했어요."));
      },
      () => {
        setBusy(null);
      },
    );
  }
  async function archive(job: Job) {
    await attempt(
      async () => {
        setJobs(await mutateRecord("api-jobs", job.id, { ...job, archived: !job.archived }, job));
      },
      (e) => {
        setError(errorMessage(e, "AI 연결 설정을 바꾸지 못했어요."));
      },
    );
  }
  return (
    <section className="tool-pane">
      {org === "all" ? <CreativeStudio /> : <Studio org={org} key={org} ko />}
      <div className="tool-controls">
        <span className="muted">생성 결과와 진행 중인 작업</span>
        <Button variant="ghost" onClick={() => setShowArchived((v) => !v)}>
          {showArchived ? "사용 중인 기록" : "보관한 기록"}
        </Button>
      </div>
      <AppTabs
        value={filter}
        onValueChange={(v) => setFilter(v as typeof filter)}
        label="생성 상태"
        items={(
          [
            ["all", "전체"],
            ["running", "대기·생성 중"],
            ["done", "완료"],
            ["failed", "실패"],
            ["unknown", "확인 필요"],
          ] as const
        ).map(([id, label]) => ({
          id,
          label: (
            <>
              {label} {visible.filter((j) => id === "all" || stage(j) === id).length}
            </>
          ),
        }))}
      />
      {error && <p role="alert">{error}</p>}
      <div className="creative-results">
        {rows.map((job) => (
          <article className="tool-card" key={job.id}>
            <small>
              {providers.find((p) => p.id === job.providerId)?.label || "AI 생성"} · {job.org}
            </small>
            <strong>
              {
                { running: "대기·생성 중", done: "완료", failed: "실패", unknown: "확인 필요" }[
                  stage(job)
                ]
              }
            </strong>
            <p>{job.prompt}</p>
            {(job.outputs?.length
              ? job.outputs
              : (job.urls?.length ? job.urls : job.url ? [job.url] : []).map((url) => ({
                  url,
                  kind: job.kind,
                }))
            ).map(({ url: remoteUrl, kind }) => {
              const local = job.localOutputs?.find((v) => v.url === remoteUrl);
              const url = local && isTauri() ? convertFileSrc(local.path) : remoteUrl;
              const mediaKind =
                kind === "audio"
                  ? "audio"
                  : kind === "image" || kind === "comfyui"
                    ? "image"
                    : "video";
              return (
                <div key={remoteUrl}>
                  <MediaPreviewButton
                    item={{
                      id: `${job.id}:${remoteUrl}`,
                      name: job.prompt.slice(0, 100) || "생성 결과",
                      kind: mediaKind,
                      url,
                      org: job.org,
                      source: "API 생성",
                    }}
                  >
                    {mediaKind === "image" ? (
                      <img loading="lazy" src={url} alt="생성 결과" style={{ maxWidth: "100%" }} />
                    ) : (
                      <span>{mediaKind === "audio" ? "음악" : "영상"} 미리보기</span>
                    )}
                  </MediaPreviewButton>
                  {local && <small>로컬 보관됨</small>}
                </div>
              );
            })}
            {stage(job) === "done" && !job.url && !job.urls?.length && !job.outputs?.length && (
              <p>완료 상태이지만 결과 주소를 받지 못했어요.</p>
            )}
            {job.storageErrors?.length ? (
              <output>
                일부 결과를 로컬에 보관하지 못했어요. 새로고침으로 다시 시도할 수 있어요.
              </output>
            ) : null}
            {job.error && <p>{errorMessage(job.error, "생성 작업을 마치지 못했어요.")}</p>}
            {job.pollError && <output>상태 조회 지연: {job.pollError}</output>}
            {stage(job) === "unknown" && (
              <p>공급자에서 접수 여부를 확인하세요. 자동으로 재요청하지 않습니다.</p>
            )}
            {job.taskId && (
              <Button
                variant="ghost"
                disabled={busy === job.id || !nativeWorkspace}
                onClick={() => void refresh(job)}
              >
                상태 확인
              </Button>
            )}
            {stage(job) !== "running" && (
              <Button variant="ghost" onClick={() => void archive(job)}>
                {job.archived ? "복원" : "기록 보관"}
              </Button>
            )}
            <small>{new Date(job.createdAt).toLocaleString("ko-KR")}</small>
          </article>
        ))}
      </div>
      {!rows.length && (
        <p className="muted">{ready ? "표시할 생성 기록이 없어요." : "생성 기록을 불러오는 중…"}</p>
      )}
      <CreativeLibrary
        org={org}
        excludePaths={jobs.flatMap((job) => job.localOutputs?.map((o) => o.path) || [])}
      />
    </section>
  );
}
