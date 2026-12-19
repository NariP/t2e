import { ErrorLine } from "@/components/ui/error-line";
import { AddonsManager } from "@/features/addons/AddonsManager";
import { attemptSync } from "@/lib/attempt";
import { useDebug } from "@/lib/debug";
import { errorMessage, ignoreOptional } from "@/lib/error-text";
import type { Provider } from "@/lib/providers";
import { type Preference, applyPreferences } from "@/lib/settings";
import { signals } from "@/lib/signals";
import { readStored, writeStored } from "@/lib/stored";
import { call, nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { useEffect, useRef, useState } from "react";
import { AgentProviderSettings } from "./agent-provider-settings";
import { setBotMotionEnabled } from "./bot-avatar";
import { HideSettings } from "./hide-settings-card";
import { savedModelSelection } from "./model-settings";
import { OrganizationManager } from "./organization-manager";
import { RemoteSettings } from "./remote-settings";
import { ServerSettings } from "./server-settings";
import { SettingsTabs } from "./settings-tabs";
import { Button } from "./ui/button";
import { Select } from "./ui/select";
import { Switch } from "./ui/switch";
import { AppTabPanel } from "./ui/tabs";
import { notifyFailure } from "./ui/toast";
import "./settings-sections.css";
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
  const [motion, setMotion] = useState(readMotion);
  const [pet, setPet] = useState(false);
  const [petError, setPetError] = useState("");
  useEffect(() => {
    if (nativeWorkspace && !remoteWorkspace)
      void call<{ enabled: boolean }>("desktop_pet_state")
        .then((v) => setPet(v.enabled))
        .catch((e) => setPetError(errorMessage(e, "설정을 바꾸지 못했어요.")));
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
      const t = takeRequestedTab() || next;
      if (t) setTab(t);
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
      ignoreOptional(
        call<{ enabled: boolean }>("desktop_pet_state").then((v) => setPet(v.enabled)),
      );
  });
  const [debug, setDebug] = useDebug();
  function update(key: string, value: string) {
    applyPreferences([{ key, label: key, value }]);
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
            <h3>화면</h3>
            <div className="settings-row">
              <span className="settings-label">테마</span>
              <Select
                label="테마"
                value={theme}
                onValueChange={(v) => {
                  setTheme(v);
                  update("my-agent.theme", v);
                }}
                options={[
                  { value: "light", label: "라이트" },
                  { value: "dark", label: "다크" },
                ]}
              />
            </div>
            <div className="settings-row">
              <span className="settings-label">사이드바 기본 상태</span>
              <Select
                label="사이드바"
                value={collapsed}
                onValueChange={(v) => {
                  setCollapsed(v);
                  update("my-agent.sidebar-collapsed", v);
                }}
                options={[
                  { value: "false", label: "펼치기" },
                  { value: "true", label: "접기" },
                ]}
              />
            </div>
            <div className="settings-row">
              <span className="settings-label">봇 애니메이션</span>
              <Switch
                label="봇 애니메이션"
                checked={motion === "on"}
                onChange={(checked) => {
                  const next = checked ? "on" : "off";
                  setMotion(next);
                  writeStored("t2e.bot-motion", next);
                  setBotMotionEnabled(checked);
                }}
              />
            </div>
          </section>
          <section className="settings-section">
            <h3>기록</h3>
            <div className="settings-row">
              <span className="settings-label">실행 기록 보관</span>
              <Select
                label="실행 기록 보관 기간"
                value={recordDays}
                onValueChange={(v) => {
                  setRecordDays(v);
                  update("t2e.run-records.days", v);
                }}
                options={[
                  { value: "30", label: "30일" },
                  { value: "90", label: "90일" },
                  { value: "365", label: "1년" },
                  { value: "0", label: "계속 보관" },
                ]}
              />
            </div>
            <p className="settings-hint">
              대화가 끝날 때마다 자동으로 남는 실행 기록만 지워요. 직접 저장한 메모는 그대로예요.
            </p>
          </section>
          {nativeWorkspace && !remoteWorkspace && (
            <section className="settings-section">
              <h3>데스크톱 펫</h3>
              <div className="settings-row">
                <span className="settings-label">바탕화면에서 보기</span>
                <Switch
                  label="바탕화면에서 보기"
                  checked={pet}
                  onChange={(enabled) => {
                    setPetError("");
                    void call<{ enabled: boolean }>("desktop_pet_set", { enabled })
                      .then((v) => setPet(v.enabled))
                      .catch((e) => {
                        const message = errorMessage(e, "설정을 바꾸지 못했어요.");
                        setPetError(message);
                        notifyFailure("desktop-pet-set", e, "설정을 바꾸지 못했어요.");
                      });
                  }}
                />
              </div>
              <ErrorLine>{petError}</ErrorLine>
            </section>
          )}
          <HideSettings />
          <section className="settings-section">
            <h3>디버그</h3>
            <div className="settings-row">
              <span className="settings-label">
                막힘 측정 켜기
                <small>화면이 멈칫한 순간과 입력 지연을 기록해요. 평소에는 꺼 두세요.</small>
              </span>
              <Switch label="막힘 측정 켜기" checked={debug} onChange={setDebug} />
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
      </SettingsTabs>
    </div>
  );
}
export function SettingsConfirmation({
  items,
  onDone,
}: { items: Preference[]; onDone: () => void }) {
  const [error, setError] = useState("");
  return (
    <article className="settings-confirmation tool-card">
      <h3>이렇게 바꿀까요?</h3>
      {items.map((i) => (
        <p key={i.key}>
          {i.label}: {readStored(i.key) || "기본값"} → <strong>{i.value || "자동"}</strong>
        </p>
      ))}
      <ErrorLine>{error}</ErrorLine>
      <div className="inline-card-actions">
        <Button variant="outline" size="sm" onClick={onDone}>
          취소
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
                setError(errorMessage(e, "설정을 바꾸지 못했어요."));
              },
            );
          }}
        >
          적용
        </Button>
      </div>
    </article>
  );
}
