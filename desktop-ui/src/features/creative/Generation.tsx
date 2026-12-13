import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input, Textarea } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { errorMessage } from "@/lib/error-text";
import { useHostEvent } from "@/lib/host-events";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import type { Artifact, Manifest } from "../artifacts/author";
import { type Catalog, library, recommendedList, reviewedPackage } from "../artifacts/client";
import { attempt } from "../attempt";
import { ConnectorKeySettings } from "../organizations/ConnectorKeySettings";
import { selectConnectorKey } from "../organizations/connector-keys";
import { useDirectory } from "../organizations/store";
import type { Asset } from "../storage/WorkspaceMedia";
import type { Library } from "./Studio";

const generationIds = new Set([
  "1cdf423b-5ff3-5006-92e7-fd1871cc814c",
  "331538c9-2bb7-5a5f-9ed3-2451ed702b82",
  "adf954f0-d67e-55db-b81c-e6b3b78ea021",
  "dff52e9d-7c8a-572b-9217-c4beb8cea3cf",
]);
const miniMaxOrigin = "https://api.minimax.io";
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
export function Generation(props: Props) {
  return <OrganizationGeneration key={props.org} {...props} />;
}
function OrganizationGeneration({ org, ko, threads }: Props) {
  const t = (en: string, kr: string) => (ko ? kr : en);
  const [missing, setMissing] = useState<Catalog["packages"]>([]);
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
    const [items, history, catalog] = await Promise.all([
      library.list({ organization: org }),
      act<Job[]>({ op: "history", organization: org }),
      recommendedList(),
    ]);
    const connectors = items.filter((r) => r.bundle.manifest.provider === "generation");
    setSources(connectors);
    const installed = new Set(connectors.map((r) => r.bundle.manifest.packageId));
    setMissing(
      catalog.packages.filter(
        ({ packageId }) => generationIds.has(packageId) && !installed.has(packageId),
      ),
    );
    setJobs(history);
  }, [org]);
  useEffect(() => {
    void load().catch((e) => fail(String(e)));
  }, [load]);
  useHostEvent("t2e:jobs", () => {
    void load().catch((e) => fail(String(e)));
  });
  async function perform(fn: () => Promise<void>) {
    setBusy(true);
    fail("");
    await attempt(
      fn,
      (e) => fail(String(e)),
      () => setBusy(false),
    );
  }
  const origin = item?.bundle.manifest.baseUrl;
  const accountName = (id: string) => directory?.accounts.find((a) => a.id === id)?.label ?? id;
  return (
    <section className="flex flex-col items-start justify-items-start gap-3">
      <h3 className="text-sm font-semibold">{t("Generation", "미디어 생성")}</h3>
      {missing.map((pkg) => (
        <Button
          key={pkg.packageId}
          variant="outline"
          disabled={blocked}
          onClick={() =>
            void perform(async () => {
              const preview = await reviewedPackage(pkg.packageId);
              await library.install(preview, { organization: org });
              await load();
            })
          }
        >
          {t(`Add ${pkg.name}`, `${pkg.name} 추가`)}
        </Button>
      ))}
      {item && origin && (
        <>
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            {t("Generation service", "생성 서비스")}
            <Select
              label={t("Generation service", "생성 서비스")}
              value={item.id}
              disabled={!!draft}
              onValueChange={choose}
              options={sources.map((r) => ({ value: r.id, label: r.bundle.manifest.name }))}
            />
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
            <output className="text-[13px] text-muted-foreground">
              {t("Verified", "확인됨")} · {accountName(verification.account)}
            </output>
          )}
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            {t("Result conversation", "결과를 받을 대화")}
            <Select
              label={t("Result conversation", "결과를 받을 대화")}
              value={conversation?.id ?? ""}
              disabled={!!draft}
              onValueChange={selectThread}
              options={threads.map((r) => ({ value: r.id, label: `${r.space} · ${r.title}` }))}
            />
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
            <p className="text-[13px] leading-relaxed text-muted-foreground">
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
          <h4 className="text-sm font-semibold">
            {t("Review paid generation", "생성 과금 요청 검토")}
          </h4>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {draft.service} · {accountName(draft.input.account)} · {draft.input.model}
          </p>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {threads.find((v) => v.id === draft.input.thread)?.title} ·{" "}
            {new Date(draft.input.schedule * 1000).toLocaleString()}
          </p>
          <p className="text-[13px] leading-relaxed text-muted-foreground">{draft.input.prompt}</p>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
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
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
      {jobs.length > 0 && (
        <section className="flex flex-col items-start justify-items-start gap-3">
          <h4 className="text-sm font-semibold">{t("Generation queue", "생성 대기열")}</h4>
          <ul className="flex flex-col gap-1.5 text-[13px]">
            {jobs.map((job) => (
              <li key={job.id}>
                <p className="text-[13px] leading-relaxed text-muted-foreground">
                  {job.prompt} · {job.state}
                  {job.remote && ` · ${job.remote}`}
                </p>
                {job.error && (
                  <p className="text-[13px] leading-relaxed text-muted-foreground">
                    {errorMessage(
                      job.error,
                      { ko: "생성 작업을 마치지 못했어요.", en: "Could not complete generation." },
                      ko ? "ko" : "en",
                    )}
                  </p>
                )}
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
function defaultModel(kind: string, baseUrl: Manifest["baseUrl"]) {
  if (kind === "audio") return "auto";
  if (kind === "image") return "image-01";
  if (baseUrl === miniMaxOrigin) return "MiniMax-H3";
  if (baseUrl === "https://ark.ap-southeast.bytepluses.com") return "seedance-2-0";
  return "doubao-seedance-2-0-260128";
}
function Composer({ org, thread, item, ko, busy, submit }: FormProps) {
  const t = (en: string, kr: string) => (ko ? kr : en);
  const m = item.bundle.manifest;
  const kinds = (m.actions ?? [])
    .filter((v) => v.operation === "create")
    .map((v) => (v.id === "music" ? "audio" : v.id));
  const [kind, select] = useState(kinds[0] ?? "");
  const [model, changeModel] = useState(defaultModel(kinds[0] ?? "", m.baseUrl));
  const [prompt, setPrompt] = useState("");
  const [ratio, setRatio] = useState("1:1");
  const [duration, setDuration] = useState(6);
  const resolutions: [string, string] =
    m.baseUrl === miniMaxOrigin ? ["768P", "2K"] : ["720p", "480p"];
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
      className="flex flex-col items-start gap-3"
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
      <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
        {t("Media type", "생성 유형")}
        <Select
          label={t("Media type", "생성 유형")}
          value={kind}
          onValueChange={(k) => {
            select(k);
            changeModel(defaultModel(k, m.baseUrl));
            setRefs([]);
          }}
          options={kinds.map((v) => ({ value: v, label: v }))}
        />
      </Label>
      <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
        {t("Model", "모델")}
        <Input
          value={model}
          required
          maxLength={120}
          onChange={(e) => changeModel(e.currentTarget.value)}
        />
      </Label>
      <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
        {t("Generation prompt", "생성 프롬프트")}
        <Textarea
          maxLength={3000}
          required
          value={prompt}
          onChange={(e) => setPrompt(e.currentTarget.value)}
        />
      </Label>
      {kind !== "audio" && (
        <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
          {t("Aspect ratio", "화면 비율")}
          <Select
            label={t("Aspect ratio", "화면 비율")}
            value={ratio}
            onValueChange={setRatio}
            options={["1:1", "16:9", "9:16", "4:3", "3:4"].map((v) => ({ value: v, label: v }))}
          />
        </Label>
      )}
      {kind === "video" && (
        <>
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            {t("Duration (seconds)", "영상 길이(초)")}
            <Input
              type="number"
              min={4}
              max={15}
              value={duration}
              onChange={(e) => setDuration(e.currentTarget.valueAsNumber)}
            />
          </Label>
          <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            {t("Resolution", "해상도")}
            <Select
              label={t("Resolution", "해상도")}
              value={resolution}
              onValueChange={setResolution}
              options={resolutions.map((v) => ({ value: v, label: v }))}
            />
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
            <Checkbox
              key={file.digest + file.name}
              checked={refs.includes(file)}
              disabled={!refs.includes(file) && refs.length >= (kind === "image" ? 1 : 3)}
              onChange={(checked) =>
                setRefs(checked ? [...refs, file] : refs.filter((v) => v !== file))
              }
            >
              {t("Reference", "참조")} · {file.name}
            </Checkbox>
          ))}
      <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
        {t("Schedule generation", "생성 예약")}
        <Input
          type="datetime-local"
          value={schedule}
          onChange={(e) => setTime(e.currentTarget.value)}
        />
      </Label>
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
      <Button type="submit" disabled={busy || !prompt.trim()}>
        {t("Review generation", "생성 요청 검토")}
      </Button>
    </form>
  );
}
