import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { refreshBots } from "@/lib/bots";
import { errorMessage } from "@/lib/error-text";
import { formatNumber } from "@/lib/format";
import { useAction } from "@/lib/use-action";
import { call } from "@/lib/workspace";
import { useState } from "react";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";

export type BotMemoryResetPreview = {
  dryRun: boolean;
  mode: string;
  beforeChars: number;
  afterChars: number;
  removedCount: number;
  removedLines?: string[];
  projectRunsToDelete?: number;
  projectRunsDeleted?: number;
  backupKeys?: string[];
};

export function BotMemoryReset({
  botId,
  disabled,
  onReset,
}: {
  botId: string;
  disabled: boolean;
  onReset: () => void;
}) {
  const t = useText();
  const [preview, setPreview] = useState<BotMemoryResetPreview | null>(null);
  const [reground, setReground] = useState(false);
  const [keepSoulOnHard, setKeepSoulOnHard] = useState(true);
  const [lastResult, setLastResult] = useState<BotMemoryResetPreview | null>(null);
  const { busy, error, run: execute } = useAction("");

  async function runReset(mode: "smart_clean" | "hard_reset", dryRun: boolean) {
    if (disabled || busy) return;
    await execute(
      async () => {
        const result = await call("bot_control", {
          projectId: "",
          operation: "memoryReset",
          input: {
            id: botId,
            mode,
            dryRun,
            keepSoul: mode === "hard_reset" ? keepSoulOnHard : true,
            reground,
            pruneProjectRunsKeep: 30,
          },
        });
        if (dryRun) {
          setPreview(result);
          setLastResult(null);
          return;
        }
        setPreview(null);
        setLastResult(result);
        refreshBots();
        onReset();
      },
      (reason: unknown) =>
        errorMessage(reason, {
          en: "Could not clean up the bot memory.",
          ko: "봇 기억을 세척하지 못했어요.",
        }),
    );
  }

  const isBusy = disabled || busy;
  const smartPreview = t("Preview smart cleanup", "스마트 세척 미리보기");
  const hardPreview = t("Preview blank reset", "백지 초기화 미리보기");

  return (
    <div className="flex flex-col gap-2 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={isBusy}
          onClick={() => void runReset("smart_clean", true)}
        >
          {smartPreview}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={isBusy}
          onClick={() => void runReset("hard_reset", true)}
        >
          {hardPreview}
        </Button>
      </div>
      <div className="bot-choice text-xs text-muted-foreground">
        <Checkbox checked={reground} disabled={isBusy} onChange={setReground}>
          {t(
            "Reread the project's AGENTS and CLAUDE rules",
            "프로젝트 AGENTS·CLAUDE 규칙 다시 읽기",
          )}
        </Checkbox>
        <Checkbox checked={keepSoulOnHard} disabled={isBusy} onChange={setKeepSoulOnHard}>
          {t("Keep SOUL on a blank reset too", "백지 초기화 때도 SOUL 유지")}
        </Checkbox>
      </div>
      {error && (
        <ErrorLine
          error={error}
          failed={{ en: "Memory cleanup failed.", ko: "기억 세척에 실패했어요." }}
        />
      )}
      {preview && (
        <div className="flex flex-col gap-2 rounded-lg border border-border p-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <strong>{preview.mode === "hard_reset" ? hardPreview : smartPreview}</strong>
            <span>
              {t(
                "{before} → {after} characters · Lines to clear: {removed} · Run memories to clean up: {runs}",
                "{before}자 → {after}자 · 비울 {removed}줄 · 실행 기억 {runs}건 정리",
                {
                  before: formatNumber(preview.beforeChars),
                  after: formatNumber(preview.afterChars),
                  removed: formatNumber(preview.removedCount),
                  runs: formatNumber(preview.projectRunsToDelete ?? 0),
                },
              )}
            </span>
          </div>
          {preview.removedLines && preview.removedLines.length > 0 && (
            <ul className="flex max-h-28 flex-col gap-1 overflow-y-auto text-muted-foreground">
              {preview.removedLines.slice(0, 8).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setPreview(null)}>
              {t("Close", "닫기")}
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={isBusy}
              onClick={() =>
                void runReset(preview.mode === "hard_reset" ? "hard_reset" : "smart_clean", false)
              }
            >
              {t("Back up and apply", "백업 후 적용")}
            </Button>
          </div>
        </div>
      )}
      {lastResult && (
        <p className="text-xs text-muted-foreground">
          {t(
            "Memory cleanup done ({before} → {after} characters, backups: {backups}, run memories cleaned up: {runs}).",
            "기억 세척을 마쳤어요 ({before}자 → {after}자, 백업 {backups}건, 실행 기억 {runs}건 정리).",
            {
              before: formatNumber(lastResult.beforeChars),
              after: formatNumber(lastResult.afterChars),
              backups: lastResult.backupKeys?.length ?? 0,
              runs: formatNumber(lastResult.projectRunsDeleted ?? 0),
            },
          )}
        </p>
      )}
    </div>
  );
}
