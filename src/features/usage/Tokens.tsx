import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { attempt } from "../../lib/attempt";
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
    <Card>
      <CardHeader>
        <CardTitle>{t("Local AI usage", "로컬 AI 사용량")}</CardTitle>
      </CardHeader>
      <CardContent>
        <Button disabled={busy} onClick={() => void load(false)}>
          {t("Show stored usage", "저장된 사용량 보기")}
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => void load(true)}>
          {t("Include direct Claude and Codex usage", "Claude·Codex 직접 사용량 포함")}
        </Button>
        <Label>
          {t("Subscription runner", "구독 실행기")}
          <Select
            value={quotaRunner}
            onChange={(e) => {
              const choice = runnerChoices.find((c) => c.id === e.target.value);
              if (choice) setQuotaRunner(choice.id);
            }}
          >
            {runnerChoices.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </Label>
        <Button disabled={busy} onClick={() => void load(false, quotaRunner)}>
          {t("Refresh subscription limits", "구독 한도 새로고침")}
        </Button>
        {stats && (
          <>
            <h3>{t("Last seven days", "최근 7일")}</h3>
            {!stats.rows.length ? (
              <p>{t("No usage receipts for this period.", "이 기간의 사용 기록이 없어요.")}</p>
            ) : (
              <table>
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
            <h3>{t("Subscription limits", "구독 한도")}</h3>
            {!stats.limits.length && (
              <p>
                {t(
                  "No quota snapshot in the local CLI records.",
                  "로컬 CLI 기록에 한도 정보가 없어요.",
                )}
              </p>
            )}
            <ul>
              {stats.limits.map((l) => (
                <li key={`${l.provider}:${l.bucket}`}>
                  {l.provider} · {l.bucket} · {l.used}% · {t("Resets", "초기화")} {day(l.resetsAt)}{" "}
                  · {t("Observed", "확인")} {day(l.seen)}
                </li>
              ))}
            </ul>
          </>
        )}
        {error && <p role="alert">{error}</p>}
      </CardContent>
    </Card>
  );
}
