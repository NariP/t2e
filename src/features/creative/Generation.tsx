import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import byte from "../../../integrations/byteplus-video/artifact.json";
import mini from "../../../integrations/minimax-creative/artifact.json";
import music from "../../../integrations/mureka-music/artifact.json";
import seed from "../../../integrations/seedance-video/artifact.json";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { Textarea } from "../../components/ui/textarea";
import { attempt } from "../../lib/attempt";
import type { Artifact, Manifest } from "../artifacts/author";
import { library } from "../artifacts/client";
import { useJobUpdates } from "../jobs/useJobUpdates";
import { ConnectorKeySettings } from "../organizations/ConnectorKeySettings";
import { selectConnectorKey } from "../organizations/connector-keys";
import { useDirectory } from "../organizations/store";
import type { Asset } from "../storage/WorkspaceMedia";
import type { Library } from "./Studio";

const stock = [mini, seed, byte, music];
type Job = {
  id: string;
  thread: string;
  state: string;
  prompt: string;
  remote: string;
  error: string;
  due: number;
};
type Request = {
  thread: string;
  organization: string;
  connector: string;
  revision: number;
  account: string;
  model: string;
  kind: string;
  prompt: string;
  references: { digest: string; name: string }[];
  schedule: number;
  duration: number;
  ratio: string;
  resolution: string;
};
type Review = { id: string; service: string; input: Request };
const act = <T,>(request: Record<string, unknown>) => invoke<T>("creative_action", { request });
type Props = { org: string; ko: boolean; threads: Library["threads"] };
const today = () => Math.floor(Date.now() / 1000);
export function Generation({ org, ko, threads }: Props) {
  const t = (en: string, kr: string) => (ko ? kr : en);
  const [sources, setSources] = useState<Artifact[]>([]);
  const [connector, choose] = useState("");
  const [thread, selectThread] = useState("");
  const [verification, verified] = useState<{ source: string; account: string } | null>(null);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [blocked, setBusy] = useState(false);
  const [error, fail] = useState("");
  const [draft, review] = useState<Review | null>(null);
  const { directory } = useDirectory();
  const item = sources.find((r) => r.id === connector) ?? sources[0];
  const conversation = threads.find((r) => r.id === thread) ?? threads[0];
  const load = useCallback(async () => {
    const [items, history] = await Promise.all([
      library.list({ organization: org }),
      act<Job[]>({ op: "history", organization: org }),
    ]);
    setSources(items.filter((r) => r.bundle.manifest.provider === "generation"));
    setJobs(history);
  }, [org]);
  useEffect(() => {
    void load().catch((e) => fail(String(e)));
  }, [load]);
  useJobUpdates(() => {
    void load().catch((e) => fail(String(e)));
  });
  async function perform(fn: () => Promise<void>) {
    setBusy(true);
    fail("");
    await attempt(
      async () => {
        await fn();
      },
      async (e) => {
        fail(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  const origin = item?.bundle.manifest.baseUrl;
  const missing = stock.filter(
    (m) => !sources.some((r) => r.bundle.manifest.packageId === m.packageId),
  );
  const accountName = (id: string) => directory?.accounts.find((a) => a.id === id)?.label ?? id;
  return (
    <section>
      <h3>{t("Generation", "미디어 생성")}</h3>
      {missing.length > 0 && (
        <Button
          variant="outline"
          disabled={blocked}
          onClick={() =>
            void perform(async () => {
              for (const m of missing) {
                await library.install(
                  {
                    origin: `local:creative-services/${org}/${m.packageId}`,
                    commit: null,
                    bundle: { manifest: m as Manifest, files: {} },
                  },
                  { organization: org },
                );
              }
              await load();
            })
          }
        >
          {t("Add generation connectors", "생성 커넥터 추가")}
        </Button>
      )}
      {item && origin && (
        <>
          <Label>
            {t("Generation service", "생성 서비스")}
            <Select
              value={item.id}
              disabled={!!draft}
              onChange={(e) => choose(e.currentTarget.value)}
            >
              {sources.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.bundle.manifest.name}
                </option>
              ))}
            </Select>
          </Label>
          <ConnectorKeySettings
            key={item.id}
            connectorId={item.id}
            organization={org}
            origin={origin}
          />
          <Button
            variant="outline"
            disabled={blocked}
            onClick={() =>
              void perform(async () => {
                verified(null);
                const key = await selectConnectorKey(item.id, org, origin, true);
                if (key.kind !== "ready")
                  throw Error(
                    t(
                      "Select the saved connector account first.",
                      "먼저 커넥터에 저장된 계정을 선택하세요.",
                    ),
                  );
                const result = await invoke<{ verified: boolean }>("run_artifact_action", {
                  call: {
                    id: item.id,
                    revision: item.revision,
                    action: "health",
                    requestId: crypto.randomUUID(),
                    context: { organization: org },
                    mode: "ask",
                    confirmed: true,
                    account: key.id,
                  },
                });
                if (!result.verified)
                  throw Error(t("Connection could not be verified.", "연결을 확인할 수 없어요."));
                verified({ source: item.id, account: key.id });
              })
            }
          >
            {t("Check generation connection", "생성 연결 확인")}
          </Button>
          {verification?.source === item.id && (
            <output>
              {t("Verified", "확인됨")} · {accountName(verification.account)}
            </output>
          )}
          <Label>
            {t("Result conversation", "결과를 받을 대화")}
            <Select
              value={conversation?.id ?? ""}
              disabled={!!draft}
              onChange={(e) => selectThread(e.currentTarget.value)}
            >
              {threads.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.space} · {r.title}
                </option>
              ))}
            </Select>
          </Label>
          {conversation && !draft && (
            <Composer
              key={item.id + conversation.id}
              ko={ko}
              item={item}
              thread={conversation.id}
              org={org}
              busy={blocked}
              submit={(r) =>
                void perform(async () => {
                  const key = await selectConnectorKey(item.id, org, origin, true);
                  if (key.kind !== "ready")
                    throw Error(
                      t(
                        "Choose a saved account in Connector credentials first.",
                        "커넥터 자격 설정에서 사용할 계정을 선택하세요.",
                      ),
                    );
                  review(await act<Review>({ op: "review", input: { ...r, account: key.id } }));
                })
              }
            />
          )}
          {!conversation && (
            <p>
              {t(
                "Create a conversation to receive generated media.",
                "생성 결과를 받을 대화를 먼저 만드세요.",
              )}
            </p>
          )}
        </>
      )}
      {draft && (
        <section aria-label={t("Generation review", "생성 검토")}>
          <h4>{t("Review paid generation", "생성 과금 요청 검토")}</h4>
          <p>
            {draft.service} · {accountName(draft.input.account)} · {draft.input.model}
          </p>
          <p>
            {threads.find((v) => v.id === draft.input.thread)?.title} ·{" "}
            {new Date(draft.input.schedule * 1000).toLocaleString()}
          </p>
          <p>{draft.input.prompt}</p>
          <p>
            {draft.input.kind} · {draft.input.ratio}
            {draft.input.kind === "video" &&
              ` · ${draft.input.duration}s · ${draft.input.resolution}`}
          </p>
          {draft.input.references.map((r) => (
            <p key={r.digest}>
              {t("Upload reference", "전송할 참조 파일")} · {r.name}
            </p>
          ))}
          <Button
            disabled={blocked}
            onClick={() =>
              void perform(async () => {
                await act({ op: "confirm", organization: org, id: draft.id });
                review(null);
                await load();
              })
            }
          >
            {t("Approve generation", "생성 승인")}
          </Button>
          <Button
            disabled={blocked}
            variant="outline"
            onClick={() =>
              void perform(async () => {
                await act({ op: "cancel", organization: org, id: draft.id });
                review(null);
                await load();
              })
            }
          >
            {t("Cancel request", "요청 취소")}
          </Button>
        </section>
      )}
      {error && <p role="alert">{error}</p>}
      {jobs.length > 0 && (
        <section>
          <h4>{t("Generation queue", "생성 대기열")}</h4>
          <ul>
            {jobs.map((job) => (
              <li key={job.id}>
                <p>
                  {job.prompt} · {job.state}
                  {job.remote && ` · ${job.remote}`}
                </p>
                {job.error && <p>{job.error}</p>}
                {(job.state === "queued" || job.state === "blocked") && (
                  <Button
                    disabled={blocked}
                    variant="outline"
                    onClick={() =>
                      void perform(async () => {
                        await act({
                          op: job.state === "queued" ? "cancel" : "retry",
                          organization: org,
                          id: job.id,
                        });
                        await load();
                      })
                    }
                  >
                    {job.state === "queued"
                      ? t("Cancel queued submission", "예약 요청 취소")
                      : t("Check existing result", "기존 결과 다시 확인")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </section>
  );
}
type FormProps = {
  org: string;
  thread: string;
  item: Artifact;
  ko: boolean;
  busy: boolean;
  submit: (r: Omit<Request, "account">) => void;
};
function Composer({ org, thread, item, ko, busy, submit }: FormProps) {
  const t = (en: string, kr: string) => (ko ? kr : en);
  const m = item.bundle.manifest;
  const kinds = (m.actions ?? [])
    .filter((v) => v.operation === "create")
    .map((v) => (v.id === "music" ? "audio" : v.id));
  const [kind, select] = useState(kinds[0] ?? "");
  const defaultModel = (k: string) =>
    k === "audio"
      ? "auto"
      : k === "image"
        ? "image-01"
        : m.baseUrl === mini.baseUrl
          ? "MiniMax-H3"
          : m.baseUrl === byte.baseUrl
            ? "seedance-2-0"
            : "doubao-seedance-2-0-260128";
  const [model, changeModel] = useState(defaultModel(kinds[0] ?? ""));
  const [prompt, setPrompt] = useState("");
  const [ratio, setRatio] = useState("1:1");
  const [duration, setDuration] = useState(6);
  const resolutions: [string, string] =
    m.baseUrl === mini.baseUrl ? ["768P", "2K"] : ["720p", "480p"];
  const [resolution, setResolution] = useState(resolutions[0]);
  const [schedule, setTime] = useState("");
  const [files, setFiles] = useState<Asset[]>([]);
  const [refs, setRefs] = useState<Asset[]>([]);
  const [error, fail] = useState("");
  useEffect(() => {
    let active = true;
    void invoke<Asset[]>("media_list", { thread })
      .then((v) => {
        if (active) setFiles(v);
      })
      .catch((e) => {
        if (active) fail(String(e));
      });
    return () => {
      active = false;
    };
  }, [thread]);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit({
          organization: org,
          thread,
          connector: item.id,
          revision: item.revision,
          kind,
          model,
          prompt,
          ratio,
          duration,
          resolution,
          schedule: schedule ? Math.floor(new Date(schedule).getTime() / 1000) : today(),
          references: refs.map(({ name, digest }) => ({ name, digest })),
        });
      }}
    >
      <Label>
        {t("Media type", "생성 유형")}
        <Select
          value={kind}
          onChange={(e) => {
            const k = e.currentTarget.value;
            select(k);
            changeModel(defaultModel(k));
            setRefs([]);
          }}
        >
          {kinds.map((v) => (
            <option key={v}>{v}</option>
          ))}
        </Select>
      </Label>
      <Label>
        {t("Model", "모델")}
        <Input
          value={model}
          required
          maxLength={120}
          onChange={(e) => changeModel(e.currentTarget.value)}
        />
      </Label>
      <Label>
        {t("Generation prompt", "생성 프롬프트")}
        <Textarea
          maxLength={3000}
          required
          value={prompt}
          onChange={(e) => setPrompt(e.currentTarget.value)}
        />
      </Label>
      {kind !== "audio" && (
        <Label>
          {t("Aspect ratio", "화면 비율")}
          <Select value={ratio} onChange={(e) => setRatio(e.currentTarget.value)}>
            {["1:1", "16:9", "9:16", "4:3", "3:4"].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </Select>
        </Label>
      )}
      {kind === "video" && (
        <>
          <Label>
            {t("Duration (seconds)", "영상 길이(초)")}
            <Input
              type="number"
              min={4}
              max={15}
              value={duration}
              onChange={(e) => setDuration(e.currentTarget.valueAsNumber)}
            />
          </Label>
          <Label>
            {t("Resolution", "해상도")}
            <Select value={resolution} onChange={(e) => setResolution(e.currentTarget.value)}>
              {resolutions.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </Select>
          </Label>
        </>
      )}
      {kind !== "audio" &&
        files
          .filter((f) =>
            (kind === "image" ? /\.(png|jpe?g|webp)$/iu : /\.(png|jpe?g|webp|mp4|mp3|wav)$/iu).test(
              f.name,
            ),
          )
          .map((file) => (
            <Label key={file.digest + file.name}>
              <input
                type="checkbox"
                checked={refs.includes(file)}
                disabled={!refs.includes(file) && refs.length >= (kind === "image" ? 1 : 3)}
                onChange={(e) =>
                  setRefs(
                    e.currentTarget.checked ? [...refs, file] : refs.filter((v) => v !== file),
                  )
                }
              />
              {t("Reference", "참조")} · {file.name}
            </Label>
          ))}
      <Label>
        {t("Schedule generation", "생성 예약")}
        <Input
          type="datetime-local"
          value={schedule}
          onChange={(e) => setTime(e.currentTarget.value)}
        />
      </Label>
      {error && <p role="alert">{error}</p>}
      <Button type="submit" disabled={busy || !prompt.trim()}>
        {t("Review generation", "생성 요청 검토")}
      </Button>
    </form>
  );
}
