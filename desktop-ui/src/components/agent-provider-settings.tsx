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
        <div className="settings-head-group">
          <h3>AI · 프로필</h3>
          <p className="settings-hint">
            각 AI의 계정 프로필과 새 실행에 쓸 기본 모델·에포트를 설정해요.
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
        <div
          className="flex flex-col gap-3.5"
          role="tabpanel"
          aria-label={providerName(selected, true)}
        >
          <RunnerProfilesSection key={selected} provider={selected} />
          <p className="custom-provider-desc">
            전역 기본 프로필 변경은 새 실행부터 적용되며 실행 중인 세션은 중단되지 않아요.
          </p>
          <div className="settings-model-labels">
            <span>모델</span>
            <span>에포트</span>
          </div>
          <ModelSettings
            provider={selected}
            {...models[selected]}
            onChange={(s) => {
              onChangeModel(selected, s);
              signals.settingsChange.send();
            }}
          />
        </div>
      </section>
      <CustomProviderRegistry />
      <ModelTierSettings />
    </>
  );
}
