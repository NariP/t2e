import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { errorMessage } from "@/lib/error-text";
import { useHostEvent } from "@/lib/host-events";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";
import type { Artifact } from "../artifacts/author";
import { type Catalog, library, recommendedList, reviewedPackage } from "../artifacts/client";
import { attempt } from "../attempt";
import { ConnectorKeySettings } from "../organizations/ConnectorKeySettings";
import { selectConnectorKey } from "../organizations/connector-keys";
import { useDirectory } from "../organizations/store";
import { Composer } from "./Composer";
import type { Library } from "./Studio";
import type { Engine, Request } from "./engine";

const generationIds = new Set([
  "1cdf423b-5ff3-5006-92e7-fd1871cc814c",
  "331538c9-2bb7-5a5f-9ed3-2451ed702b82",
  "adf954f0-d67e-55db-b81c-e6b3b78ea021",
  "dff52e9d-7c8a-572b-9217-c4beb8cea3cf",
]);
type Job = {
  id: string;
  thread: string;
  state: string;
  prompt: string;
  remote: string;
  error: string;
  due: number;
};
type Review = { id: string; service: string; input: Request; asksFirst: boolean };
const act = <T,>(request: Record<string, unknown>) => invoke<T>("creative_action", { request });
type Props = { org: string; ko: boolean; threads: Library["threads"] };
export function Generation(props: Props) {
  return <OrganizationGeneration key={props.org} {...props} />;
}
function OrganizationGeneration({ org, ko, threads }: Props) {
  const t = (en: string, kr: string) => (ko ? kr : en);
  const [missing, setMissing] = useState<Catalog["packages"]>([]);
  const [sources, setSources] = useState<Artifact[]>([]);
  const [engines, setEngines] = useState<Engine[]>([]);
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
    const [items, history, catalog, available] = await Promise.all([
      library.list({ organization: org }),
      act<Job[]>({ op: "history", organization: org }),
      recommendedList(),
      act<Engine[]>({ op: "engines", organization: org }),
    ]);
    const connectors = items.filter((r) => r.bundle.manifest.provider === "generation");
    setSources(connectors);
    setEngines(available);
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
  const engine = engines.find((e) => e.connector === item?.id);
  async function savedAccount(id: string, at: string, message: string) {
    if (!engine?.requiresAuth) return "";
    const key = await selectConnectorKey(id, org, at, true);
    if (key.kind !== "ready") throw Error(message);
    return key.id;
  }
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
          {engine?.requiresAuth && (
            <ConnectorKeySettings
              key={item.id}
              connectorId={item.id}
              organization={org}
              origin={origin}
            />
          )}
          <Button
            variant="outline"
            disabled={blocked}
            onClick={() =>
              void perform(async () => {
                verified(null);
                const account = await savedAccount(
                  item.id,
                  origin,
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
                    account: account || null,
                  },
                });
                if (!result.verified)
                  throw Error(t("Connection could not be verified.", "연결을 확인할 수 없어요."));
                verified({ source: item.id, account });
              })
            }
          >
            {t("Check generation connection", "생성 연결 확인")}
          </Button>
          {verification?.source === item.id && (
            <output className="text-[13px] text-muted-foreground">
              {[t("Verified", "확인됨"), accountName(verification.account)]
                .filter(Boolean)
                .join(" · ")}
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
          {conversation && engine && !draft && (
            <Composer
              key={item.id + conversation.id}
              ko={ko}
              engine={engine}
              thread={conversation.id}
              org={org}
              busy={blocked}
              submit={(r) =>
                void perform(async () => {
                  const account = await savedAccount(
                    item.id,
                    origin,
                    t(
                      "Choose a saved account in Connector credentials first.",
                      "커넥터 자격 설정에서 사용할 계정을 선택하세요.",
                    ),
                  );
                  review(await act<Review>({ op: "review", input: { ...r, account } }));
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
            {draft.asksFirst
              ? t("Review paid generation", "생성 과금 요청 검토")
              : t("Review generation", "생성 요청 검토")}
          </h4>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {[draft.service, accountName(draft.input.account), draft.input.model]
              .filter(Boolean)
              .join(" · ")}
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
