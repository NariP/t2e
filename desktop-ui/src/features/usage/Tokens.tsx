import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { attempt } from "../attempt";
import { type Language, type RunnerId, runnerChoices } from "../onboarding/model";
type Usage = {
  since: number;
  through: number;
  rows: {
    provider: string;
    model: string;
    source: "app" | "direct";
    tokens: number;
    usd: number | null;
  }[];
  limits: { provider: string; bucket: string; used: number; resetsAt: number; seen: number }[];
};
export function Tokens({ language }: { language: Language }) {
  const ko = language === "ko";
  const t = (en: string, kr: string) => (ko ? kr : en);
  const [quotaRunner, setQuotaRunner] = useState<RunnerId>("codex");
  const [stats, setStats] = useState<Usage | null>(null);
  const [busy, work] = useState(false);
  const [error, report] = useState("");
  const day = (seconds: number) => new Date(seconds * 1000).toLocaleString(ko ? "ko-KR" : "en-US");
  async function load(includeDirect: boolean, quota?: RunnerId) {
    work(true);
    report("");
    await attempt(
      async () => {
        setStats(
          quota
            ? await invoke<Usage>("usage_refresh_quota", { runner: quota })
            : await invoke<Usage>("usage_tokens", { includeDirect }),
        );
      },
      async (e) => {
        report(String(e));
      },
      async () => {
        work(false);
      },
    );
  }
  return (
    <Card className="gap-4 rounded-[14px] py-5 shadow-none">
      <CardHeader className="px-5">
        <CardTitle className="text-[15px]">{t("Local AI usage", "로컬 AI 사용량")}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col px-5 gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button disabled={busy} onClick={() => void load(false)}>
            {t("Show stored usage", "저장된 사용량 보기")}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void load(true)}>
            {t("Include direct Claude and Codex usage", "Claude·Codex 직접 사용량 포함")}
          </Button>
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Label className="flex min-w-60 flex-1 flex-col gap-1.5 text-[13px] font-medium">
            {t("Subscription runner", "구독 실행기")}
            <Select
              label={t("Subscription runner", "구독 실행기")}
              value={quotaRunner}
              onValueChange={(next) => {
                const choice = runnerChoices.find((c) => c.id === next);
                if (choice) setQuotaRunner(choice.id);
              }}
              options={runnerChoices.map((c) => ({ value: c.id, label: c.name }))}
            />
          </Label>
          <Button disabled={busy} onClick={() => void load(false, quotaRunner)}>
            {t("Refresh subscription limits", "구독 한도 새로고침")}
          </Button>
        </div>
        {stats && (
          <>
            <h3 className="text-sm font-semibold">{t("Last seven days", "최근 7일")}</h3>
            {!stats.rows.length ? (
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                {t("No usage receipts for this period.", "이 기간의 사용 기록이 없어요.")}
              </p>
            ) : (
              <table className="w-full text-left text-[13px] [&_td]:border-t [&_td]:border-border [&_td]:py-2 [&_td]:pr-3 [&_th]:pb-2 [&_th]:pr-3 [&_th]:font-medium [&_th]:text-muted-foreground">
                <thead>
                  <tr>
                    {[
                      t("Source", "출처"),
                      t("Runner / model", "실행기 / 모델"),
                      t("Tokens", "토큰"),
                      t("API equivalent (USD)", "API 환산액 (USD)"),
                    ].map((v) => (
                      <th key={v}>{v}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {stats.rows.map((r) => (
                    <tr key={`${r.provider}:${r.model}:${r.source}`}>
                      <td>{r.source === "app" ? "t2e" : t("Direct CLI", "CLI 직접 사용")}</td>
                      <td>
                        {r.provider} / {r.model}
                      </td>
                      <td>{r.tokens.toLocaleString()}</td>
                      <td>
                        {r.usd === null
                          ? t("Rate unavailable", "단가 미확인")
                          : r.usd.toLocaleString("en-US", {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 5,
                            })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <h3 className="text-sm font-semibold">{t("Subscription limits", "구독 한도")}</h3>
            {!stats.limits.length && (
              <p className="text-[13px] leading-relaxed text-muted-foreground">
                {t(
                  "No quota snapshot in the local CLI records.",
                  "로컬 CLI 기록에 한도 정보가 없어요.",
                )}
              </p>
            )}
            <ul className="flex flex-col gap-1 text-[13px] empty:hidden">
              {stats.limits.map((l) => (
                <li key={`${l.provider}:${l.bucket}`}>
                  {l.provider} · {l.bucket} · {l.used}% · {t("Resets", "초기화")} {day(l.resetsAt)}{" "}
                  · {t("Observed", "확인")} {day(l.seen)}
                </li>
              ))}
            </ul>
          </>
        )}
        {error && (
          <p role="alert" className="text-[13px] text-destructive">
            {error}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
