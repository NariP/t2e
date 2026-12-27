import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { errorMessage } from "@/lib/error-text";
import { useKept } from "@/lib/kept-state";
import {
  PROVIDERS,
  type Provider,
  crossReviewer,
  defaultReviewer,
  isProvider,
  providerById,
  providerName,
} from "@/lib/providers";
import { readStored, writeStored } from "@/lib/stored";
import { useAction } from "@/lib/use-action";
import { useOrgSessionRows, useWorkspaceProjects } from "@/lib/use-workspace";
import { call, nativeWorkspace } from "@/lib/workspace";
import { useState } from "react";
import { savedModelSelection } from "./model-settings";
import type { WorkSeed } from "./project-workspace";
import { Button } from "./ui/button";
import { Textarea } from "./ui/input";
import { Item } from "./ui/rows";
import { Select } from "./ui/select";

const reviewOrder = [crossReviewer, ...PROVIDERS.filter((id) => id !== crossReviewer)];

export function ReviewPanel({
  org,
  onProject,
}: { org: string; onProject: (seed: WorkSeed) => void }) {
  const t = useText();
  const { projects } = useWorkspaceProjects(org);
  const sessions = useOrgSessionRows(org, (s) =>
    s.reviewOnly
      ? {
          id: s.id,
          projectId: s.projectId,
          provider: s.provider,
          title: s.title,
          status: s.status,
        }
      : undefined,
  );
  const [projectId, setProject] = useState("");
  const [first, setFirst] = useState(() => readStored("t2e.review.first") || crossReviewer);
  const [second, setSecond] = useState(() => readStored("t2e.review.second") || defaultReviewer);
  const [edited, setPrompt] = useKept<string | null>("review-draft", null);
  const prompt =
    edited ??
    t(
      "Review the current changes for bugs, regression risks and missing tests.",
      "현재 변경 사항에서 버그, 회귀 위험, 테스트 누락을 검토해 주세요.",
    );
  const { busy, error, run: execute } = useAction("");
  const id = projects.some((p) => p.id === projectId) ? projectId : projects[0]?.id || "";
  async function start() {
    await execute(
      async () => {
        const sid = await call("mutual_review", {
          projectId: id,
          first,
          second,
          prompt,
          firstModel: savedModelSelection(first as Provider).model,
          secondModel: savedModelSelection(second as Provider).model,
        });
        onProject({
          projectId: id,
          sessionId: sid,
          provider: first as Provider,
          prompt: "",
          nonce: Date.now(),
        });
      },
      (e) => errorMessage(e, t("Could not start the review.", "리뷰를 시작하지 못했어요.")),
    );
  }
  const options = reviewOrder.map((value) => ({ value, label: providerName(value, true) }));
  const fallbackPeer = (chosen: string) => {
    return isProvider(chosen) ? providerById[chosen].reviewer : crossReviewer;
  };
  return (
    <div className="tool-pane">
      <h2>{t("Cross-review", "상호 리뷰")}</h2>
      <p>
        {t(
          "A first review cross-checked by a different runner. Runs read-only and records the results in the project.",
          "첫 리뷰와 다른 실행기의 교차 검증. 읽기 전용으로 실행하며 결과는 프로젝트에 기록해요.",
        )}
      </p>
      <Select
        label={t("Review project", "리뷰 프로젝트")}
        value={id}
        onValueChange={setProject}
        options={projects.map((p) => ({ value: p.id, label: p.name }))}
      />
      <div className="tool-controls">
        <Select
          label={t("First review", "첫 리뷰")}
          value={first}
          onValueChange={(v) => {
            setFirst(v);
            writeStored("t2e.review.first", v);
            if (v === second) {
              const nextSecond = fallbackPeer(v);
              setSecond(nextSecond);
              writeStored("t2e.review.second", nextSecond);
            }
          }}
          options={options}
        />
        <span>↔</span>
        <Select
          label={t("Cross-check", "교차 검증")}
          value={second}
          onValueChange={(v) => {
            setSecond(v);
            writeStored("t2e.review.second", v);
            if (v === first) {
              const nextFirst = fallbackPeer(v);
              setFirst(nextFirst);
              writeStored("t2e.review.first", nextFirst);
            }
          }}
          options={options}
        />
      </div>
      <Textarea
        aria-label={t("Review request", "리뷰 요청")}
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
      />
      <Button
        disabled={!nativeWorkspace || !id || busy || !prompt.trim() || first === second}
        onClick={() => void start()}
      >
        {t("Start cross-review", "상호 리뷰 시작")}
      </Button>
      <small>
        {t(
          "Runs up to twice and uses your subscription. If a run stops or fails, it doesn't go on to the next step.",
          "최대 2회 실행하며 구독 사용량을 사용합니다. 중단·실패하면 다음 단계로 넘어가지 않아요.",
        )}
      </small>
      <ErrorLine>{error}</ErrorLine>
      {sessions.map((s) => (
        <Item
          variant="outline"
          className="tool-card"
          key={s.id}
          onClick={() =>
            onProject({
              projectId: s.projectId,
              sessionId: s.id,
              provider: s.provider,
              prompt: "",
              nonce: Date.now(),
            })
          }
        >
          {s.title} · {s.status}
        </Item>
      ))}
    </div>
  );
}
