import { PROVIDERS, type Provider, providerName } from "@/lib/providers";
import { signals } from "@/lib/signals";
import { useState } from "react";
import { CustomProviderRegistry } from "./custom-provider-registry";
import { type ModelSelection, ModelSettings } from "./model-settings";
import { ModelTierSettings } from "./model-tier-settings";
import { RunnerProfilesSection } from "./runner-profiles-section";
import { Button } from "./ui/button";

export function AgentProviderSettings({
  models,
  onChangeModel,
}: {
  models: Record<Provider, ModelSelection>;
  onChangeModel: (provider: Provider, selection: ModelSelection) => void;
}) {
  const [selected, setSelected] = useState<Provider>("claude");
  return (
    <>
      <section className="settings-section">
        <div className="settings-group-head flex-col items-start gap-2.5">
          <div className="settings-head-group">
            <h3>AI 실행기 및 계정 프로필</h3>
            <p className="settings-hint">
              실행기별로 여러 계정을 격리 저장하고 기본 모델·에포트를 고릅니다. 전역 기본 프로필
              변경은 새 실행부터 적용되며 실행 중인 세션은 중단되지 않아요.
            </p>
          </div>
          <div
            className="provider-segmented inline-flex items-center gap-1 self-start rounded-xl bg-muted/65 p-1"
            role="tablist"
            aria-label="AI 실행기 선택"
          >
            {PROVIDERS.map((provider) => {
              const active = selected === provider;
              return (
                <Button
                  key={provider}
                  type="button"
                  role="tab"
                  size="sm"
                  variant={active ? "secondary" : "ghost"}
                  className={active ? "is-active" : undefined}
                  aria-selected={active}
                  onClick={() => setSelected(provider)}
                >
                  {providerName(provider, true)}
                </Button>
              );
            })}
          </div>
        </div>
        <div className="settings-card" role="tabpanel" aria-label={providerName(selected, true)}>
          <RunnerProfilesSection key={selected} provider={selected} />
          <div className="settings-row border-t border-border">
            <span className="settings-label">
              기본 모델 및 에포트
              <small>특수 지정이 없을 때 새 대화에 적용되는 기본값입니다.</small>
            </span>
            <ModelSettings
              provider={selected}
              {...models[selected]}
              onChange={(s) => {
                onChangeModel(selected, s);
                signals.settingsChange.send();
              }}
            />
          </div>
        </div>
      </section>
      <CustomProviderRegistry />
      <ModelTierSettings />
    </>
  );
}
