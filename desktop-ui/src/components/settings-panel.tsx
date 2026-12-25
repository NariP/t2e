import { ErrorLine } from "@/components/ui/error-line";
import { AddonsManager } from "@/features/addons/AddonsManager";
import { useText } from "@/features/organizations/language";
import { attemptSync } from "@/lib/attempt";
import { useDebug } from "@/lib/debug";
import { errorMessage, ignoreOptional } from "@/lib/error-text";
import type { Provider } from "@/lib/providers";
import { type Preference, applyPreferences, settingLabel } from "@/lib/settings";
import { signals } from "@/lib/signals";
import { readStored, writeStored } from "@/lib/stored";
import { call, nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { useEffect, useRef, useState } from "react";
import { AgentProviderSettings } from "./agent-provider-settings";
import { setBotMotionEnabled } from "./bot-avatar";
import { DisplayLanguageSettings } from "./display-language-settings";
import { HideSettings } from "./hide-settings-card";
import { savedModelSelection } from "./model-settings";
import { OrganizationManager } from "./organization-manager";
import { OverlaySettings } from "./overlay-settings";
import { RemoteSettings } from "./remote-settings";
import { ScheduleTimeZoneSettings } from "./schedule-time-zone-settings";
import { ServerSettings } from "./server-settings";
import { SettingsTabs } from "./settings-tabs";
import { Button } from "./ui/button";
import { Select } from "./ui/select";
import { Switch } from "./ui/switch";
import { AppTabPanel } from "./ui/tabs";
import { notifyFailure } from "./ui/toast";
import "./settings-sections.css";
const failed = { en: "Could not change the setting.", ko: "설정을 바꾸지 못했어요." };
const readMotion = () => (readStored("t2e.bot-motion") === "off" ? "off" : "on");
let requestedTab = "";
export function requestSettingsTab(tab: string) {
  requestedTab = tab;
  signals.settingsTab.send(tab);
}
const takeRequestedTab = () => {
  const t = requestedTab;
  requestedTab = "";
  return t;
};
export function SettingsPanel({
  initialTab = "general",
  onTabChange,
}: { initialTab?: string; onTabChange?: (tab: string) => void }) {
  const t = useText();
  const [motion, setMotion] = useState(readMotion);
  const [pet, setPet] = useState(false);
  const [petError, setPetError] = useState("");
  useEffect(() => {
    if (nativeWorkspace && !remoteWorkspace)
      void call("desktop_pet_state")
        .then((v) => setPet(v.enabled))
        .catch((e) => setPetError(errorMessage(e, failed)));
  }, []);
  const [tab, setTab] = useState(() => takeRequestedTab() || initialTab);
  const [theme, setTheme] = useState(readStored("my-agent.theme") || "light");
  const [collapsed, setCollapsed] = useState(readStored("my-agent.sidebar-collapsed") || "false");
  const [models, setModels] = useState(() => ({
    claude: savedModelSelection("claude"),
    codex: savedModelSelection("codex"),
    gemini: savedModelSelection("gemini"),
  }));
  const [recordDays, setRecordDays] = useState(readStored("t2e.run-records.days") || "30");
  const firstTab = useRef(initialTab);
  useEffect(() => {
    if (initialTab !== firstTab.current) {
      firstTab.current = initialTab;
      setTab(initialTab);
    }
  }, [initialTab]);
  useEffect(() => {
    const apply = (next?: string) => {
      const requested = takeRequestedTab() || next;
      if (requested) setTab(requested);
    };
    apply();
    return signals.settingsTab.on(apply);
  }, []);
  signals.settingsChange.useOn(() => {
    setMotion(readMotion());
    setTheme(readStored("my-agent.theme") || "light");
    setCollapsed(readStored("my-agent.sidebar-collapsed") || "false");
    setRecordDays(readStored("t2e.run-records.days") || "30");
    setModels({
      claude: savedModelSelection("claude"),
      codex: savedModelSelection("codex"),
      gemini: savedModelSelection("gemini"),
    });
    if (nativeWorkspace && !remoteWorkspace)
      ignoreOptional(call("desktop_pet_state").then((v) => setPet(v.enabled)));
  });
  const [debug, setDebug] = useDebug();
  function update(key: string, value: string) {
    applyPreferences([{ key, value }]);
  }
  return (
    <div className="tool-pane settings-panel">
      <SettingsTabs
        tab={tab}
        setTab={(next) => {
          setTab(next);
          onTabChange?.(next);
        }}
      >
        <AppTabPanel value="general">
          <section className="settings-section">
            <div className="settings-group-head">
              <div className="settings-head-group">
                <h3>{t("Display & behavior", "화면 및 동작")}</h3>
                <p className="settings-hint">
                  {t(
                    "Choose the app colors, the default layout and whether the desktop pet shows.",
                    "앱 화면 배색과 기본 레이아웃, 바탕화면 펫 표시를 정합니다.",
                  )}
                </p>
              </div>
            </div>
            <div className="settings-card">
              <DisplayLanguageSettings />
              <div className="settings-row">
                <span className="settings-label">
                  {t("Theme", "테마")}
                  <small>
                    {t(
                      "Change the color mode of the whole app.",
                      "화면 전체 색상 모드를 바꿉니다.",
                    )}
                  </small>
                </span>
                <fieldset
                  data-block="div"
                  className="m-0 inline-flex gap-0.5 rounded-[10px] border border-border bg-secondary p-[3px]"
                  aria-label={t("Theme", "테마")}
                >
                  {[
                    { value: "light", label: t("Light", "라이트") },
                    { value: "dark", label: t("Dark", "다크") },
                  ].map((option) => {
                    const active = theme === option.value;
                    return (
                      <Button
                        key={option.value}
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-pressed={active}
                        className={
                          active
                            ? "h-auto rounded-[7px] bg-card px-3 py-1.5 text-[12.5px] font-semibold text-foreground shadow-[0_1px_2px_var(--shadow-row)] hover:bg-card"
                            : "h-auto rounded-[7px] px-3 py-1.5 text-[12.5px] font-medium text-muted-foreground hover:text-foreground"
                        }
                        onClick={() => {
                          setTheme(option.value);
                          update("my-agent.theme", option.value);
                        }}
                      >
                        {option.label}
                      </Button>
                    );
                  })}
                </fieldset>
              </div>
              <div className="settings-row">
                <span className="settings-label">
                  {t("Default sidebar state", "사이드바 기본 상태")}
                  <small>
                    {t(
                      "Choose whether the left menu is expanded or collapsed when the app opens.",
                      "앱을 처음 열 때 왼쪽 메뉴를 펼칠지 접을지 정합니다.",
                    )}
                  </small>
                </span>
                <Select
                  label={t("Sidebar", "사이드바")}
                  value={collapsed}
                  onValueChange={(v) => {
                    setCollapsed(v);
                    update("my-agent.sidebar-collapsed", v);
                  }}
                  options={[
                    { value: "false", label: t("Expand", "펼치기") },
                    { value: "true", label: t("Collapse", "접기") },
                  ]}
                />
              </div>
              <div className="settings-row">
                <span className="settings-label">
                  {t("Bot animation", "봇 애니메이션")}
                  <small>
                    {t(
                      "Bot avatars move according to their work status.",
                      "작업 상태에 따라 봇 아바타가 움직입니다.",
                    )}
                  </small>
                </span>
                <Switch
                  label={t("Bot animation", "봇 애니메이션")}
                  checked={motion === "on"}
                  onChange={(checked) => {
                    const next = checked ? "on" : "off";
                    setMotion(next);
                    writeStored("t2e.bot-motion", next);
                    setBotMotionEnabled(checked);
                  }}
                />
              </div>
              {nativeWorkspace && !remoteWorkspace && (
                <div className="settings-row">
                  <span className="settings-label">
                    {t("Desktop pet", "바탕화면 펫")}
                    <small>
                      {t(
                        "Floats on the desktop and shows work status and items waiting for you.",
                        "바탕화면 위에 떠서 작업 현황과 확인 대기 알림을 보여 줍니다.",
                      )}
                    </small>
                    <ErrorLine>{petError}</ErrorLine>
                  </span>
                  <Switch
                    label={t("Show on desktop", "바탕화면에서 보기")}
                    checked={pet}
                    onChange={(enabled) => {
                      setPetError("");
                      void call("desktop_pet_set", { enabled })
                        .then((v) => setPet(v.enabled))
                        .catch((e) => {
                          setPetError(errorMessage(e, failed));
                          notifyFailure("desktop-pet-set", e, failed);
                        });
                    }}
                  />
                </div>
              )}
            </div>
          </section>
          {nativeWorkspace && !remoteWorkspace && <ScheduleTimeZoneSettings />}
          <HideSettings />
          <section className="settings-section">
            <div className="settings-group-head">
              <div className="settings-head-group">
                <h3>{t("Records & diagnostics", "기록 및 진단")}</h3>
              </div>
            </div>
            <div className="settings-card">
              <div className="settings-row">
                <span className="settings-label">
                  {t("Keep run records", "실행 기록 보관")}
                  <small>
                    {t(
                      "Only clears the run records saved automatically after each chat. Notes you saved stay.",
                      "대화가 끝날 때마다 자동으로 남는 실행 기록만 정리합니다. 직접 저장한 메모는 유지됩니다.",
                    )}
                  </small>
                </span>
                <Select
                  label={t("Run record retention", "실행 기록 보관 기간")}
                  value={recordDays}
                  onValueChange={(v) => {
                    setRecordDays(v);
                    update("t2e.run-records.days", v);
                  }}
                  options={[
                    { value: "30", label: t("30 days", "30일") },
                    { value: "90", label: t("90 days", "90일") },
                    { value: "365", label: t("1 year", "1년") },
                    { value: "0", label: t("Keep forever", "계속 보관") },
                  ]}
                />
              </div>
              <div className="settings-row">
                <span className="settings-label">
                  {t("Measure stutter", "막힘 측정 켜기")}
                  <small>
                    {t(
                      "Records moments the screen stalls and input lag. Keep it off normally.",
                      "화면이 멈칫한 순간과 입력 지연을 기록해요. 평소에는 꺼 두세요.",
                    )}
                  </small>
                </span>
                <Switch
                  label={t("Measure stutter", "막힘 측정 켜기")}
                  checked={debug}
                  onChange={setDebug}
                />
              </div>
            </div>
          </section>
        </AppTabPanel>
        {!remoteWorkspace && (
          <AppTabPanel value="organizations">
            <OrganizationManager />
          </AppTabPanel>
        )}
        <AppTabPanel value="agents">
          <AgentProviderSettings
            models={models}
            onChangeModel={(provider: Provider, selection) =>
              setModels((old) => ({ ...old, [provider]: selection }))
            }
          />
        </AppTabPanel>
        <AppTabPanel value="remote">
          <RemoteSettings />
        </AppTabPanel>
        {!remoteWorkspace && (
          <AppTabPanel value="servers">
            <ServerSettings />
          </AppTabPanel>
        )}
        {!remoteWorkspace && (
          <AppTabPanel value="addons">
            <AddonsManager />
          </AppTabPanel>
        )}
        {nativeWorkspace && !remoteWorkspace && (
          <AppTabPanel value="overlay">
            <OverlaySettings />
          </AppTabPanel>
        )}
      </SettingsTabs>
    </div>
  );
}
export function SettingsConfirmation({
  items,
  onDone,
}: { items: Preference[]; onDone: () => void }) {
  const t = useText();
  const [error, setError] = useState("");
  return (
    <article className="settings-confirmation tool-card">
      <h3>{t("Change it like this?", "이렇게 바꿀까요?")}</h3>
      {items.map((i) => (
        <p key={i.key}>
          {settingLabel(t, i.key)}: {readStored(i.key) || t("Default", "기본값")} →{" "}
          <strong>{i.value || t("Auto", "자동")}</strong>
        </p>
      ))}
      <ErrorLine>{error}</ErrorLine>
      <div className="inline-card-actions">
        <Button variant="outline" size="sm" onClick={onDone}>
          {t("Cancel", "취소")}
        </Button>
        <Button
          size="sm"
          onClick={() => {
            attemptSync(
              () => {
                applyPreferences(items);
                onDone();
              },
              (e) => {
                setError(errorMessage(e, failed));
              },
            );
          }}
        >
          {t("Apply", "적용")}
        </Button>
      </div>
    </article>
  );
}
