import { timings } from "./timings";
import "./preferences.css";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../../components/ui/card";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import { runnerChoices } from "../onboarding/model";
import { type Bot, query } from "../workspace/api";
import { TierBoard } from "./TierBoard";
import { type Language, OrganizationLanguage, useText } from "./language";
import {
  type Preferences,
  type Theme,
  changeHidden,
  effortChoices,
  visibleResource,
} from "./preferences";
import { updatePreferences, usePreferences } from "./preferences-store";
import { useDirectory } from "./store";

const togglePrivacy = () =>
  updatePreferences((s) => ({ ...s, privacy: { ...s.privacy, enabled: !s.privacy.enabled } }));

export function PreferenceEffects() {
  const { value } = usePreferences();
  useEffect(() => {
    if (!value) return;
    const el = document.documentElement;
    el.dataset.theme = value.theme;
    el.dataset.botMotion = String(value.botMotion);
    el.dataset.sidebarCollapsed = String(value.sidebarCollapsed);
    el.style.colorScheme = value.theme === "system" ? "light dark" : value.theme;
  }, [value]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.metaKey && event.shiftKey && !event.altKey && event.key.toLowerCase() === "h") {
        event.preventDefault();
        if (!event.repeat)
          void togglePrivacy().catch((e) =>
            window.dispatchEvent(new CustomEvent("t2e:settings-error", { detail: String(e) })),
          );
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  useEffect(() => {
    timings.enable(value?.debug ?? false);
    if (!value?.debug || !window.requestAnimationFrame) return;
    let previous: number | null = null;
    let raf = 0;
    const frame = (now: number) => {
      if (document.visibilityState === "visible" && previous !== null) {
        const gap = now - previous;
        if (timings.frame(gap)) window.dispatchEvent(new Event("t2e:frame-stall"));
      }
      previous = document.visibilityState === "visible" ? now : null;
      raf = window.requestAnimationFrame(frame);
    };
    const reset = () => {
      previous = null;
    };
    document.addEventListener("visibilitychange", reset);
    raf = window.requestAnimationFrame(frame);
    return () => {
      window.cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", reset);
    };
  }, [value?.debug]);
  return null;
}

export default function Settings({ language }: { language?: Language } = {}) {
  return (
    <OrganizationLanguage.Provider value={language ?? null}>
      <SettingsForm />
    </OrganizationLanguage.Provider>
  );
}
function SettingsForm() {
  const t = useText();
  const { directory, error: directoryError } = useDirectory();
  const { value, error } = usePreferences();
  const [notice, setNotice] = useState("");
  const [bots, setBots] = useState<Bot[]>([]);
  const [stats, setStats] = useState(timings.snapshot);
  useEffect(() => {
    let alive = true;
    query<Bot[]>({ kind: "bots" })
      .then((rows) => {
        if (alive) setBots(rows);
      })
      .catch((e) => {
        if (alive) setNotice(String(e));
      });
    const record = () => setStats(timings.snapshot());
    window.addEventListener("t2e:frame-stall", record);
    return () => {
      alive = false;
      window.removeEventListener("t2e:frame-stall", record);
    };
  }, []);
  if (!value || !directory) return <output>{error ?? directoryError ?? ""}</output>;
  function change(f: (s: Preferences) => Preferences) {
    void updatePreferences(f).catch((e) => setNotice(String(e)));
  }
  return (
    <Card className="settings-panel">
      <CardHeader>
        <CardTitle>{t("Settings", "설정")}</CardTitle>
      </CardHeader>
      <CardContent className="settings-section">
        <p>
          {t(
            "In chat, type settings list to see the settings you can read and change.",
            "채팅에서 ‘설정 목록’을 입력하면 조회·변경할 수 있는 설정을 볼 수 있어요.",
          )}
        </p>
        <Label className="settings-row">
          {t("Theme", "테마")}{" "}
          <Select
            value={value.theme}
            onChange={(e) => {
              const theme = e.target.value as Theme;
              change((s) => ({ ...s, theme }));
            }}
          >
            <option value="system">{t("System", "시스템")}</option>
            <option value="light">{t("Light", "라이트")}</option>
            <option value="dark">{t("Dark", "다크")}</option>
          </Select>
        </Label>
        <Label className="settings-row">
          <Input
            type="checkbox"
            checked={value.sidebarCollapsed}
            onChange={(e) => {
              const sidebarCollapsed = e.target.checked;
              change((s) => ({ ...s, sidebarCollapsed }));
            }}
          />
          {t("Compact sidebar", "사이드바 접기")}
        </Label>
        <Label className="settings-row">
          <Input
            type="checkbox"
            checked={value.botMotion}
            onChange={(e) => {
              const botMotion = e.target.checked;
              change((s) => ({ ...s, botMotion }));
            }}
          />
          {t("Animate bots", "봇 움직임")}
        </Label>
        <Label className="settings-row">
          {t("Keep automatic run records", "자동 실행 기록 보관 기간")}
          <Input
            type="number"
            min={0}
            max={3650}
            key={value.runHistoryDays}
            defaultValue={value.runHistoryDays}
            onBlur={(e) => {
              const days = e.currentTarget.valueAsNumber;
              if (
                Number.isInteger(days) &&
                days >= 0 &&
                days <= 3650 &&
                days !== value.runHistoryDays
              )
                change((s) => ({ ...s, runHistoryDays: days }));
            }}
          />
          <small>{t("0 keeps records indefinitely.", "0일은 계속 보관합니다.")}</small>
        </Label>
        <Label className="settings-row">
          {t("First mutual reviewer", "상호 리뷰 첫 실행기")}
          <Select
            value={value.firstReviewer}
            onChange={(e) => {
              const firstReviewer = e.target.value as Preferences["firstReviewer"];
              change((s) => ({ ...s, firstReviewer }));
            }}
          >
            <option value="claude">Claude → Codex</option>
            <option value="codex">Codex → Claude</option>
          </Select>
        </Label>
        <Button
          variant="outline"
          onClick={() => window.dispatchEvent(new CustomEvent("t2e:open-addon", { detail: "pet" }))}
        >
          {t("Desktop Pet settings", "데스크톱 펫 설정")}
        </Button>
        <Button
          variant="outline"
          onClick={() => {
            window.location.hash = "remote";
          }}
        >
          {t("Remote device settings", "원격 기기 설정")}
        </Button>
        <fieldset>
          <legend>{t("Default models", "기본 모델")}</legend>
          {runnerChoices.map((r) => (
            <Label key={r.id}>
              {r.name}{" "}
              <Input
                key={value.models[r.id]}
                defaultValue={value.models[r.id]}
                onBlur={(e) => {
                  const model = e.target.value.trim();
                  if (model !== value.models[r.id])
                    change((s) => ({ ...s, models: { ...s.models, [r.id]: model } }));
                }}
              />
            </Label>
          ))}
        </fieldset>
        <fieldset>
          <legend>{t("Default effort", "기본 추론 강도")}</legend>
          {runnerChoices.map((r) => (
            <Label key={r.id}>
              {t(`${r.name} effort`, `${r.name} 추론 강도`)}
              <Select
                value={value.efforts[r.id]}
                onChange={(e) => {
                  const effort = e.target.value;
                  change((s) => ({ ...s, efforts: { ...s.efforts, [r.id]: effort } }));
                }}
              >
                {effortChoices.map((e) => (
                  <option value={e} key={e}>
                    {e || t("CLI default", "CLI 기본값")}
                  </option>
                ))}
              </Select>
            </Label>
          ))}
        </fieldset>
        <TierBoard value={value} />
        <fieldset>
          <legend>{t("Hide when sharing your screen", "화면 공유 시 가리기")}</legend>
          {directory.organizations.map((o) => (
            <Label key={o.id}>
              <Input
                type="checkbox"
                checked={value.privacy.organizations.includes(o.id)}
                onChange={(e) => {
                  const checked = e.target.checked;
                  change((s) => ({
                    ...s,
                    privacy: changeHidden(s.privacy, "organizations", o.id, checked),
                  }));
                }}
              />
              {o.name}
            </Label>
          ))}
          {bots
            .filter((b) => visibleResource(value.privacy, b.org, b.id))
            .map((b) => (
              <Label key={b.id}>
                <Input
                  type="checkbox"
                  checked={value.privacy.bots.includes(b.id)}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    change((s) => ({
                      ...s,
                      privacy: changeHidden(s.privacy, "bots", b.id, checked),
                    }));
                  }}
                />
                {b.name}
              </Label>
            ))}
          <Button onClick={() => void togglePrivacy().catch((e) => setNotice(String(e)))}>
            {t("Toggle visibility (⌘⇧H)", "가리기 전환 (⌘⇧H)")}
          </Button>
        </fieldset>
        <Label className="settings-row">
          <Input
            type="checkbox"
            checked={value.debug}
            onChange={(e) => {
              const debug = e.target.checked;
              setStats({ renders: [], stalls: 0, peak: 0 });
              change((s) => ({ ...s, debug }));
            }}
          />
          {t("Measure UI stalls", "화면 지연 측정")}
        </Label>
        {value.debug && (
          <>
            <Button variant="ghost" onClick={() => setStats(timings.snapshot())}>
              {t("Refresh render timings", "렌더 시간 새로고침")}
            </Button>
            <output>
              {t("Frames over 50 ms", "50ms 이상 프레임")} · {stats.stalls} · {stats.peak} ms
            </output>
            <ul aria-label={t("Render timings", "렌더 시간")}>
              {stats.renders.map((r, i) => (
                <li key={`${i}-${r.view}`}>
                  {r.view} · {r.ms} ms
                </li>
              ))}
            </ul>
          </>
        )}
        {notice && <output>{notice}</output>}
      </CardContent>
    </Card>
  );
}
