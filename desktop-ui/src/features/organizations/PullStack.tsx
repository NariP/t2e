import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { errorMessage } from "@/lib/error-text";
import { textFor } from "@/lib/translation";
import { useAction } from "@/lib/use-action";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import type { Artifact } from "../artifacts/author";
import { library } from "../artifacts/client";
import { ConnectorKeySettings } from "./ConnectorKeySettings";
import type { GitState } from "./GitCards";
import { selectConnectorKey } from "./connector-keys";
import { type Pull, planStack, pullConnector, repositoryFromOrigin } from "./pr-stack";
const failed = {
  ko: "PR 스택 작업을 마치지 못했어요.",
  en: "The pull request stack action did not finish.",
};

export interface Completed {
  operation: string;
  head: string;
  conflict: boolean;
}
type Props = {
  state: GitState;
  ko: boolean;
  done: Completed | null;
  review: (op: "restack" | "push", target: string, upstream: string) => Promise<void>;
};
export function PullStack(props: Props) {
  const repo = repositoryFromOrigin(props.state.remote);
  const [opened, open] = useState(false);
  const t = textFor(props.ko ? "ko" : "en");
  if (!repo) return null;
  return (
    <>
      <Button variant="outline" aria-expanded={opened} onClick={() => open(!opened)}>
        {t("Pull request stack", "PR 스택")}
      </Button>
      {opened && <Review key={repo} repo={repo} {...props} />}
    </>
  );
}
function Review({ state, ko, done, review, repo }: Props & { repo: string }) {
  const t = textFor(ko ? "ko" : "en");
  const [options, setOptions] = useState<Artifact[]>([]);
  const [id, choose] = useState("");
  const item = options.find((a) => a.id === id);
  const [rows, setRows] = useState<Pull[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [reviewBase, setReviewBase] = useState(false);
  const { busy, error, run: execute, setError } = useAction("");
  const [notice, setNotice] = useState("");
  const org = state.organization;
  const project = state.project;
  useEffect(() => {
    let live = true;
    library
      .list({ org, projectId: project })
      .then((all) => {
        if (!live) return;
        const matches = all.filter(
          (a) =>
            a.bundle.manifest.provider === "githubPulls" &&
            a.bundle.manifest.actions?.some(
              (action) => action.id === "pulls" && action.path === `/repos/${repo}/pulls`,
            ),
        );
        setOptions(matches);
        choose(matches.length === 1 ? (matches[0]?.id ?? "") : "");
      })
      .catch((e) => {
        if (live) setError(errorMessage(e, failed));
      });
    return () => {
      live = false;
    };
  }, [setError, org, project, repo]);
  async function work(f: () => Promise<void>) {
    await execute(f, (e) => errorMessage(e, failed));
  }
  async function request<T>(action: string, body: unknown) {
    if (!item) throw Error(t("Choose a GitHub connector.", "GitHub 커넥터를 선택하세요."));
    const key = await selectConnectorKey(item.id, org, "https://api.github.com", true);
    if (key.kind !== "ready")
      throw Error(
        t("Select a GitHub account for this repository.", "이 저장소의 GitHub 계정을 선택하세요."),
      );
    return invoke<T>("run_artifact_action", {
      call: {
        id: item.id,
        revision: item.revision,
        action,
        requestId: crypto.randomUUID(),
        context: { org, projectId: project },
        mode: "ask",
        account: key.id,
        confirmed: true,
        body,
      },
    });
  }
  const current = rows.find((r) => r.head === state.branch && r.state === "open");
  const parent = current ? rows.find((r) => r.head === current.base && r.merged) : null;
  const stage = done?.conflict ? null : done?.operation;
  return (
    <section aria-label={t("Review pull request stack", "스택 검토")}>
      <p className="text-[13px] leading-relaxed text-muted-foreground">{repo}</p>
      {options.length === 0 && (
        <Button
          disabled={busy}
          onClick={() =>
            void work(async () => {
              const saved = await library.create(
                pullConnector(repo),
                { org, projectId: project },
                crypto.randomUUID(),
              );
              setOptions([saved]);
              choose(saved.id);
            })
          }
        >
          {t("Register GitHub pull request connector", "GitHub PR 커넥터 등록")}
        </Button>
      )}
      {options.length > 1 && (
        <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
          {t("GitHub connection", "GitHub 연결")}
          <Select
            label={t("GitHub connection", "GitHub 연결")}
            value={id}
            onValueChange={(next) => {
              choose(next);
              setRows([]);
              setLoaded(false);
            }}
            options={[
              { value: "", label: t("Choose", "선택") },
              ...options.map((a) => ({
                value: a.id,
                label: `${a.bundle.manifest.name} · ${a.id.slice(0, 8)}`,
              })),
            ]}
          />
        </Label>
      )}
      {item && (
        <>
          <ConnectorKeySettings connectorId={item.id} org={org} origin="https://api.github.com" />
          <Button
            disabled={busy}
            onClick={() =>
              void work(async () => {
                const list = await request<Pull[]>("pulls", null);
                setRows(planStack(list, state.branch));
                setLoaded(true);
                setReviewBase(false);
                setNotice("");
              })
            }
          >
            {t("Load pull requests", "PR 불러오기")}
          </Button>
        </>
      )}
      {loaded && !rows.length && (
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          {t("No open pull request for this branch.", "현재 브랜치에 열린 PR이 없어요.")}
        </p>
      )}
      {rows.map((r) => (
        <article key={r.number}>
          <h5>
            #{r.number} {r.title}
          </h5>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {r.head} → {r.base} · {r.merged ? "merged" : r.state}
          </p>
        </article>
      ))}
      {current && parent && !state.rebasing && (
        <>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {current.head} → {parent.base}
          </p>
          <Button
            disabled={busy}
            onClick={() => void review("restack", parent.base, parent.headSha)}
          >
            {t("Review restack", "스택 재정렬 검토")}
          </Button>
          {stage === "restack" && done?.head === state.head && (
            <Button disabled={busy} onClick={() => void review("push", "", current.headSha)}>
              {t("Review publish", "원격 변경 검토")}
            </Button>
          )}
          {stage === "push" && done?.head === state.head && (
            <Button disabled={busy} onClick={() => setReviewBase(true)}>
              {t("Review base change", "PR 기준 변경 검토")}
            </Button>
          )}
          {reviewBase && (
            <fieldset className="flex flex-col items-start gap-3 self-stretch rounded-lg border border-border p-3">
              <legend className="px-1 text-[13px] font-medium">
                #{current.number} · {current.base} → {parent.base}
              </legend>
              <Button
                disabled={busy}
                onClick={() =>
                  void work(async () => {
                    const saved = await request<Pull>("change-base", {
                      number: current.number,
                      previous: current.base,
                      base: parent.base,
                      headSha: state.head,
                    });
                    setReviewBase(false);
                    setRows(rows.map((r) => (r.number === saved.number ? saved : r)));
                    setNotice(t("Pull request base updated.", "PR 기준을 변경했어요."));
                  })
                }
              >
                {t("Update pull request base", "PR 기준 변경")}
              </Button>
              <Button variant="ghost" onClick={() => setReviewBase(false)}>
                {t("Cancel", "취소")}
              </Button>
            </fieldset>
          )}
        </>
      )}
      {notice && <output className="text-[13px] text-muted-foreground">{notice}</output>}
      <ErrorLine>{error}</ErrorLine>
    </section>
  );
}
