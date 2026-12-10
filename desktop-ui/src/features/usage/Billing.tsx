import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import manifest from "../../../../addons/billing-console/artifact.json";
import panel from "../../../../addons/billing-console/panels/balance.json";
import { reviewedAddon } from "../artifacts/reviewed";
import { attempt } from "../attempt";
import { readProfileSection } from "../bridge/profile";
import { currentBrowserTab } from "../browser/Panel";
import type { ChromeProfile, GuideState } from "../onboarding/model";
import { useDirectory } from "../organizations/store";
export const isBilling = reviewedAddon(manifest, { "panels/balance.json": panel });
type Amount = { service: string; value: string; unit: string };
export function ReadConsole({ org, ko }: { org: string; ko: boolean }) {
  const [profiles, setProfiles] = useState<ChromeProfile[]>([]);
  const [profile, choose] = useState("");
  const [result, setResult] = useState<Amount | null>(null);
  const [hint, setHint] = useState("");
  const [armed, arm] = useState(false);
  const [busy, work] = useState(false);
  const [error, report] = useState("");
  const t = (en: string, kr: string) => (ko ? kr : en);
  useEffect(() => {
    let live = true;
    void readProfileSection<GuideState>("onboarding")
      .then((s) => {
        if (live) setProfiles(s?.chrome[org] ?? []);
      })
      .catch((e) => {
        if (live) report(String(e));
      });
    return () => {
      live = false;
    };
  }, [org]);
  async function read(kind: "prepareChrome" | "readChrome" | "readBrowser") {
    if (busy) return;
    work(true);
    report("");
    setHint("");
    setResult(null);
    await attempt(
      async () => {
        const tab = currentBrowserTab(org);
        if (kind === "readBrowser" && !tab)
          throw Error(
            t(
              "Open a supported billing page in a tab for this organization.",
              "이 조직의 브라우저 탭에서 지원하는 결제 페이지를 여세요.",
            ),
          );
        const amount = await invoke<Amount | null>("billing_selection", {
          organization: org,
          action: kind === "readBrowser" ? { kind, tab } : { kind, profile },
        });
        if (kind === "prepareChrome") {
          arm(true);
          setHint(
            t(
              "Highlight one amount on the billing page. Right-click and choose “Share selected balance with T2E” within two minutes.",
              "결제 페이지에서 금액 하나를 선택하고 2분 안에 오른쪽 클릭 → “Share selected balance with T2E”를 누르세요.",
            ),
          );
        } else if (amount) {
          setResult(amount);
          arm(false);
        } else
          setHint(
            t(
              "No amount received. Select a value or start a new request.",
              "도착한 값이 없어요. 금액을 선택하거나 다시 요청하세요.",
            ),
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
    <>
      <p>
        {t(
          "Select one currency amount on the OpenAI organization billing overview or Anthropic billing settings page.",
          "OpenAI 조직의 결제 개요 또는 Anthropic 결제 설정 페이지에서 통화 기호와 금액 하나를 선택하세요.",
        )}
      </p>
      <Button variant="outline" disabled={busy} onClick={() => void read("readBrowser")}>
        {t("Read selection from in-app browser", "내장 브라우저의 선택 금액 읽기")}
      </Button>
      <Label>
        {t("Paired Chrome profile", "연결된 Chrome 프로필")}
        <Select
          label={t("Paired Chrome profile", "연결된 Chrome 프로필")}
          value={profile}
          onValueChange={(next) => {
            choose(next);
            arm(false);
            setHint("");
            setResult(null);
          }}
          options={[
            { value: "", label: t("Choose profile", "프로필 선택") },
            ...profiles.map((p) => ({ value: p.id, label: p.name })),
          ]}
        />
      </Label>
      <Button disabled={busy || !profile} onClick={() => void read("prepareChrome")}>
        {t("Request Chrome selection", "Chrome 선택 금액 요청")}
      </Button>
      {armed && (
        <Button disabled={busy} onClick={() => void read("readChrome")}>
          {t("Read selected balance", "선택 금액 확인")}
        </Button>
      )}
      {hint && <output>{hint}</output>}
      {result && (
        <>
          <output>
            {result.service} · {result.value} {result.unit}
          </output>
          <Button
            disabled={busy}
            onClick={() => {
              work(true);
              report("");
              void invoke("usage_balances", {
                organization: org,
                action: { kind: "record", ...result },
              })
                .then(() => {
                  setResult(null);
                  setHint(t("Saved to service balances.", "서비스 잔액에 저장했어요."));
                })
                .catch((e) => report(String(e)))
                .finally(() => work(false));
            }}
          >
            {t("Save this amount", "이 금액 저장")}
          </Button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
export function BillingPanel() {
  const { directory } = useDirectory();
  const [pick, setPick] = useState("");
  const org = directory?.organizations.find((o) => o.id === (pick || directory.current))?.id || "";
  const ko = document.documentElement.lang === "ko";
  return (
    <section>
      <Label>
        {ko ? "결제 조직" : "Billing organization"}
        <Select
          label={ko ? "결제 조직" : "Billing organization"}
          value={org}
          onValueChange={setPick}
          options={[
            { value: "", label: ko ? "조직 선택" : "Choose organization" },
            ...(directory?.organizations.map((o) => ({ value: o.id, label: o.name })) ?? []),
          ]}
        />
      </Label>
      {org && <ReadConsole key={org} org={org} ko={ko} />}
    </section>
  );
}
