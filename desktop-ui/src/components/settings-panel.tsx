import { AddonsManager } from "@/features/addons/AddonsManager";
import { attemptSync } from "@/lib/attempt";
import { useBots } from "@/lib/bots";
import { useDebug } from "@/lib/debug";
import { errorMessage, ignoreOptional } from "@/lib/error-text";
import { setHide, useHide } from "@/lib/hide-mode";
import { ORGS } from "@/lib/orgs";
import { PROVIDERS, providerName } from "@/lib/providers";
import { type Preference, applyPreferences } from "@/lib/settings";
import { signals } from "@/lib/signals";
import { readStored, writeStored } from "@/lib/stored";
import { call, nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { useEffect, useRef, useState } from "react";
import { setBotMotionEnabled } from "./bot-avatar";
import { CustomProviderRegistry } from "./custom-provider-registry";
import { ModelSettings, savedModelSelection } from "./model-settings";
import { ModelTierSettings } from "./model-tier-settings";
import { OrganizationManager } from "./organization-manager";
import { RemoteSettings } from "./remote-settings";
import { RunnerProfilesSection } from "./runner-profiles-section";
import { ServerSettings } from "./server-settings";
import { Button } from "./ui/button";
import { Checkbox } from "./ui/checkbox";
import { Select } from "./ui/select";
import { Switch } from "./ui/switch";
import { AppTabPanel, AppTabs } from "./ui/tabs";
import { notifyFailure } from "./ui/toast";
const readMotion = () => (readStored("t2e.bot-motion") === "off" ? "off" : "on");
let requestedTab = "";
function HideSettings() {
  const hide = useHide();
  const bots = useBots();
  const toggle = (key: "orgs" | "bots", id: string, on: boolean) =>
    setHide({ [key]: on ? [...hide[key], id] : hide[key].filter((value) => value !== id) });
  return (
    <section className="settings-section hide-settings">
      <h3>{hide.on ? "화면 표시" : "가리기"}</h3>
      {!hide.on && (
        <p>
          남에게 화면을 보여 줄 때 고른 조직과 봇을 화면에서 뺍니다. 데이터는 그대로이고 뒤에서 도는
          일도 계속 돕니다.
        </p>
      )}
      <div className="settings-row">
        <span className="settings-label">
          {hide.on ? "기본 보기로" : "지금 가리기"}
          <small>단축키 ⌘⇧H</small>
        </span>
        <Switch
          label={hide.on ? "기본 보기로" : "지금 가리기"}
          checked={hide.on}
          onChange={(on) => setHide({ on })}
        />
      </div>
      {!hide.on && (
        <>
          <div className="hide-pick">
            <span>가릴 조직</span>
            <div>
              {ORGS.map(({ id, label }) => (
                <Checkbox
                  key={id}
                  checked={hide.orgs.includes(id)}
                  onChange={(on) => toggle("orgs", id, on)}
                >
                  {label}
                </Checkbox>
              ))}
            </div>
          </div>
          <div className="hide-pick">
            <span>
              가릴 봇<small>가린 조직의 봇은 고르지 않아도 같이 가려집니다.</small>
            </span>
            <div>
              {bots
                .filter((bot) => bot.status === "active" || bot.status === "paused")
                .map((bot) => (
                  <Checkbox
                    key={bot.id}
                    checked={hide.bots.includes(bot.id)}
                    onChange={(on) => toggle("bots", bot.id, on)}
                  >
                    {bot.name}
                  </Checkbox>
                ))}
            </div>
          </div>
          <div className="settings-row">
            <span className="settings-label">가린 봇이 다른 프로젝트에서 한 일도 가리기</span>
            <Switch
              label="가린 봇이 다른 프로젝트에서 한 일도 가리기"
              checked={hide.shared}
              onChange={(shared) => setHide({ shared })}
            />
          </div>
        </>
      )}
    </section>
  );
}
export function requestSettingsTab(tab: string) {
  requestedTab = tab;
  signals.settingsTab.send(tab);
}
const takeRequestedTab = () => {
  const t = requestedTab;
  requestedTab = "";
  return t;
};
export function SettingsPanel({ initialTab = "general" }: { initialTab?: string }) {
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
  const [first, setFirst] = useState(readStored("t2e.review.first") || "codex");
  const [second, setSecond] = useState(readStored("t2e.review.second") || "claude");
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
    setFirst(readStored("t2e.review.first") || "codex");
    setSecond(readStored("t2e.review.second") || "claude");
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
      <h2>설정</h2>
      <AppTabs
        value={tab}
        onValueChange={setTab}
        label="설정 종류"
        items={[
          { id: "general", label: "일반" },
          ...(!remoteWorkspace ? [{ id: "organizations", label: "조직" }] : []),
          { id: "agents", label: "AI · 프로필" },
          { id: "remote", label: "원격 연결" },
          ...(!remoteWorkspace ? [{ id: "servers", label: "클라우드 서버" }] : []),
          ...(!remoteWorkspace ? [{ id: "addons", label: "애드온" }] : []),
        ]}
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
              <span className="settings-label">봇 움직임</span>
              <Select
                label="봇 움직임"
                value={motion}
                onValueChange={(v) => {
                  setMotion(v as "on" | "off");
                  writeStored("t2e.bot-motion", v);
                  setBotMotionEnabled(v === "on");
                }}
                options={[
                  { value: "on", label: "켜기" },
                  { value: "off", label: "끄기" },
                ]}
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
              {petError && <p role="alert">{petError}</p>}
            </section>
          )}
          <p className="utility-note">
            계정과 API 키는 ‘계정·금고’, 서비스 연결은 ‘커넥터’에서 관리하세요.
          </p>
          <HideSettings />
          <section className="settings-section">
            <h3>디버그</h3>
            <Checkbox checked={debug} onChange={setDebug}>
              막힘 측정 켜기{" "}
              <small>화면이 멈칫한 순간과 입력 지연을 기록해요. 평소에는 꺼 두세요.</small>
            </Checkbox>
          </section>
        </AppTabPanel>
        {!remoteWorkspace && (
          <AppTabPanel value="organizations">
            <OrganizationManager />
          </AppTabPanel>
        )}
        <AppTabPanel value="agents">
          {PROVIDERS.map((provider) => (
            <section className="settings-section" key={provider}>
              <h3>{providerName(provider, true)}</h3>
              <RunnerProfilesSection provider={provider} />
              <p className="custom-provider-desc">
                전역 기본 프로필 변경은 새 실행부터 적용되며 실행 중인 세션은 중단되지 않아요.
              </p>
              <div className="settings-model-labels">
                <span>모델</span>
                <span>에포트</span>
              </div>
              <ModelSettings
                provider={provider}
                {...models[provider]}
                onChange={(s) => {
                  setModels((old) => ({ ...old, [provider]: s }));
                  signals.settingsChange.send();
                }}
              />
            </section>
          ))}
          <section className="settings-section">
            <h3>상호 리뷰</h3>
            <div className="settings-row">
              <span className="settings-label">첫 리뷰</span>
              <Select
                label="첫 리뷰 기본 실행기"
                value={first}
                onValueChange={(v) => {
                  setFirst(v);
                  update("t2e.review.first", v);
                }}
                options={[
                  { value: "codex", label: "Codex" },
                  { value: "claude", label: "Claude Code" },
                ]}
              />
            </div>
            <div className="settings-row">
              <span className="settings-label">교차 검증</span>
              <Select
                label="교차 검증 기본 실행기"
                value={second}
                onValueChange={(v) => {
                  setSecond(v);
                  update("t2e.review.second", v);
                }}
                options={[
                  { value: "codex", label: "Codex" },
                  { value: "claude", label: "Claude Code" },
                ]}
              />
            </div>
          </section>
          <CustomProviderRegistry />
          <ModelTierSettings />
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
      </AppTabs>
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
      {error && <p role="alert">{error}</p>}
      <Button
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
      <Button variant="ghost" onClick={onDone}>
        취소
      </Button>
    </article>
  );
}
