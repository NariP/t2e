import { Button } from "@/components/ui/button";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { attempt } from "../attempt";
import type { Language } from "../onboarding/model";

type Status = { enabled: boolean; lastAttempt: number | null; failed: number };
export function Collector({ org, language }: { org: string; language: Language }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const t = (en: string, ko: string) => (language === "ko" ? ko : en);
  useEffect(() => {
    let live = true;
    void invoke<Status>("collector_status", { organization: org })
      .then((s) => {
        if (live) setStatus(s);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [org]);
  const set = async () => {
    if (!status || busy) return;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        setStatus(
          await invoke<Status>("collector_set", { organization: org, enabled: !status.enabled }),
        );
      },
      async (e) => {
        setError(String(e));
      },
      async () => {
        setBusy(false);
      },
    );
  };
  return (
    <section className="flex flex-col items-start justify-items-start gap-3">
      <h3 className="text-sm font-semibold">{t("Background collection", "백그라운드 수집")}</h3>
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        {t(
          "While you are logged into this Mac, check this organization's sources every 3 minutes, including when the app is closed.",
          "이 Mac에 로그인한 동안 앱을 닫아도 이 조직에 등록한 소스를 3분마다 확인해요.",
        )}
      </p>
      {status && (
        <>
          <Button disabled={busy} onClick={() => void set()}>
            {status.enabled
              ? t("Stop background collection", "백그라운드 수집 끄기")
              : t("Enable background collection", "백그라운드 수집 켜기")}
          </Button>
          {status.lastAttempt !== null && (
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {t("Last checked", "마지막 확인")} ·{" "}
              {new Date(status.lastAttempt * 1000).toLocaleString(language)}
            </p>
          )}
          {status.failed > 0 && (
            <output className="text-[13px] text-muted-foreground">
              {t("Sources awaiting retry", "재시도할 소스")} · {status.failed}
            </output>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
