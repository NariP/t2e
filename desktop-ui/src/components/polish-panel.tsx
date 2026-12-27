import { CopyButton } from "@/components/copy-button";
import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { errorMessage } from "@/lib/error-text";
import { formatNumber } from "@/lib/format";
import type { PolishRoute, Polished } from "@/lib/ipc.generated";
import { useKept } from "@/lib/kept-state";
import { modelLabel } from "@/lib/model-tiers";
import { providerName } from "@/lib/providers";
import { signals } from "@/lib/signals";
import { useAction } from "@/lib/use-action";
import { call, nativeWorkspace } from "@/lib/workspace";
import { useEffect, useState } from "react";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Textarea } from "./ui/input";

function modelName(t: Text, choice: Pick<PolishRoute, "runner" | "model">) {
  if (choice.model) return modelLabel(choice.model, t);
  return t("{provider} default model", "{provider} 기본 모델", {
    provider: providerName(choice.runner),
  });
}

function loadRoute(show: (route: PolishRoute | null) => void) {
  if (!nativeWorkspace) return;
  void call("polish_route", {})
    .then(show)
    .catch(() => show(null));
}

function NextModel() {
  const t = useText();
  const [route, setRoute] = useState<PolishRoute | null>(null);
  useEffect(() => loadRoute(setRoute), []);
  signals.modelTiersChange.useOn(() => loadRoute(setRoute));
  return (
    <div className="tool-controls">
      <small>
        {route
          ? t("Model: {model} · Polish row of the tier table", "모델: {model} · 등급표의 윤문", {
              model: modelName(t, route),
            })
          : t("Model: polish row of the tier table", "모델: 등급표의 윤문")}
      </small>
      <Button
        type="button"
        variant="link"
        size="xs"
        className="underline underline-offset-4"
        onClick={() => signals.settingsTab.send("agents")}
      >
        {t("Change in the tier table", "등급표에서 바꾸기")}
      </Button>
    </div>
  );
}

export function PolishPanel() {
  const t = useText();
  const { busy, error, run: execute, setError } = useAction("");
  const [text, setText] = useKept("polish-draft", "");
  const [humanize, setHumanize] = useKept("polish-humanize", false);
  const [result, setResult] = useKept<Polished | null>("polish-result", null);
  async function run() {
    await execute(
      async () => {
        setResult(await call("polish_text", { text, humanize }));
      },
      (e) => errorMessage(e, t("Could not finish polishing.", "다듬기 작업을 마치지 못했어요.")),
    );
  }
  return (
    <div className="tool-pane">
      <h2>{t("Polish", "윤문")}</h2>
      <p>
        {t(
          "Polishes sentences while keeping the facts and tone.",
          "사실과 말투를 유지하면서 문장을 다듬어요.",
        )}
      </p>
      <NextModel />
      <label className="tool-field">
        {t("Original", "원문")}
        <Textarea
          aria-label={t("Text to polish", "윤문 원문")}
          maxLength={5000}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t("Paste the text to polish", "다듬을 글을 붙여 넣으세요")}
        />
      </label>
      <div className="tool-controls">
        <Checkbox checked={humanize} disabled={busy} onChange={(on) => setHumanize(on)}>
          {t("Apply AI humanizer", "AI 휴머니저 적용")}
        </Checkbox>
        <small>{formatNumber(text.length)} / 5,000</small>
      </div>
      <small>
        {t(
          "When on, rules for natural phrasing are sent along.",
          "선택하면 자연스러운 문장을 위한 규칙을 함께 보내요.",
        )}
      </small>
      <Button disabled={busy || !text.trim()} onClick={() => void run()}>
        {busy ? t("Polishing…", "다듬는 중…") : t("Polish", "윤문하기")}
      </Button>
      <ErrorLine>{error}</ErrorLine>
      {result && (
        <section>
          <label className="tool-field">
            {t("Polished text", "윤문 결과")}
            <Textarea
              aria-label={t("Polished text", "윤문 결과")}
              value={result.text}
              onChange={(e) => setResult({ ...result, text: e.target.value })}
            />
          </label>
          <CopyButton
            variant="outline"
            text={result.text}
            onFailure={() =>
              setError(
                t(
                  "Could not copy. Select the result yourself.",
                  "복사하지 못했습니다. 결과를 직접 선택해 주세요.",
                ),
              )
            }
          >
            {t("Copy", "복사")}
          </CopyButton>
          <p className="muted">
            {t("Model used: {model}", "사용한 모델: {model}", { model: modelName(t, result) })}
          </p>
        </section>
      )}
    </div>
  );
}
