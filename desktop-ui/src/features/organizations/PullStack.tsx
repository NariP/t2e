import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { errorMessage } from "@/lib/error-text";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import type { Artifact } from "../artifacts/author";
import { library } from "../artifacts/client";
import { attempt } from "../attempt";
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
  if (!repo) return null;
  return (
    <>
      <Button variant="outline" aria-expanded={opened} onClick={() => open(!opened)}>
        {props.ko ? "PR 스택" : "Pull request stack"}
      </Button>
      {opened && <Review key={repo} repo={repo} {...props} />}
    </>
  );
}
function Review({ state, ko, done, review, repo }: Props & { repo: string }) {
  const [options, setOptions] = useState<Artifact[]>([]);
  const [id, choose] = useState("");
  const item = options.find((a) => a.id === id);
  const [rows, setRows] = useState<Pull[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [reviewBase, setReviewBase] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const locked = useRef(false);
  const org = state.organization;
  const project = state.project;
  useEffect(() => {
    let live = true;
    library
      .list({ organization: org, project })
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
  }, [org, project, repo]);
  async function work(f: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await f();
      },
      async (e) => {
        setError(errorMessage(e, failed));
      },
      async () => {
        setBusy(false);
        locked.current = false;
      },
    );
  }
  async function request<T>(action: string, body: unknown) {
    if (!item) throw Error(ko ? "GitHub 커넥터를 선택하세요." : "Choose a GitHub connector.");
    const key = await selectConnectorKey(item.id, org, "https://api.github.com", true);
    if (key.kind !== "ready")
      throw Error(
        ko
          ? "이 저장소의 GitHub 계정을 선택하세요."
          : "Select a GitHub account for this repository.",
      );
    return invoke<T>("run_artifact_action", {
      call: {
        id: item.id,
        revision: item.revision,
        action,
        requestId: crypto.randomUUID(),
        context: { organization: org, project },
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
    <section aria-label={ko ? "스택 검토" : "Review pull request stack"}>
      <p className="text-[13px] leading-relaxed text-muted-foreground">{repo}</p>
      {options.length === 0 && (
        <Button
          disabled={busy}
          onClick={() =>
            void work(async () => {
              const saved = await library.create(
                pullConnector(repo),
                { organization: org, project },
                crypto.randomUUID(),
              );
              setOptions([saved]);
              choose(saved.id);
            })
          }
        >
          {ko ? "GitHub PR 커넥터 등록" : "Register GitHub pull request connector"}
        </Button>
      )}
      {options.length > 1 && (
        <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
          {ko ? "GitHub 연결" : "GitHub connection"}
          <Select
            label={ko ? "GitHub 연결" : "GitHub connection"}
            value={id}
            onValueChange={(next) => {
              choose(next);
              setRows([]);
              setLoaded(false);
            }}
            options={[
              { value: "", label: ko ? "선택" : "Choose" },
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
          <ConnectorKeySettings
            connectorId={item.id}
            organization={org}
            origin="https://api.github.com"
          />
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
            {ko ? "PR 불러오기" : "Load pull requests"}
          </Button>
        </>
      )}
      {loaded && !rows.length && (
        <p className="text-[13px] leading-relaxed text-muted-foreground">
          {ko ? "현재 브랜치에 열린 PR이 없어요." : "No open pull request for this branch."}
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
            {ko ? "스택 재정렬 검토" : "Review restack"}
          </Button>
          {stage === "restack" && done?.head === state.head && (
            <Button disabled={busy} onClick={() => void review("push", "", current.headSha)}>
              {ko ? "원격 변경 검토" : "Review publish"}
            </Button>
          )}
          {stage === "push" && done?.head === state.head && (
            <Button disabled={busy} onClick={() => setReviewBase(true)}>
              {ko ? "PR 기준 변경 검토" : "Review base change"}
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
                    setNotice(ko ? "PR 기준을 변경했어요." : "Pull request base updated.");
                  })
                }
              >
                {ko ? "PR 기준 변경" : "Update pull request base"}
              </Button>
              <Button variant="ghost" onClick={() => setReviewBase(false)}>
                {ko ? "취소" : "Cancel"}
              </Button>
            </fieldset>
          )}
        </>
      )}
      {notice && <output className="text-[13px] text-muted-foreground">{notice}</output>}
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
