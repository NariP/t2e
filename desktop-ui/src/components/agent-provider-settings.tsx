import { useText } from "@/features/organizations/language";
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
  const t = useText();
  const [selected, setSelected] = useState<Provider>("claude");
  return (
    <>
      <section className="settings-section">
        <div className="flex flex-col items-start gap-2.5 px-0.5">
          <div className="settings-head-group">
            <h3>{t("AI runners and account profiles", "AI 실행기 및 계정 프로필")}</h3>
            <p className="settings-hint">
              {t(
                "Keep several accounts apart for each runner and choose the default model and effort. A new global default profile applies from the next run and does not stop running sessions.",
                "실행기별로 여러 계정을 격리 저장하고 기본 모델·에포트를 고릅니다. 전역 기본 프로필 변경은 새 실행부터 적용되며 실행 중인 세션은 중단되지 않아요.",
              )}
            </p>
          </div>
          <div
            className="inline-flex gap-0.5 self-start rounded-[10px] border border-border bg-secondary p-[3px]"
            role="tablist"
            aria-label={t("Choose AI runner", "AI 실행기 선택")}
          >
            {PROVIDERS.map((provider) => {
              const active = selected === provider;
              return (
                <Button
                  key={provider}
                  type="button"
                  role="tab"
                  size="sm"
                  variant="ghost"
                  className={
                    active
                      ? "h-auto rounded-[7px] bg-card px-3 py-1.5 text-[12.5px] font-semibold text-foreground shadow-[0_1px_2px_var(--shadow-row)] hover:bg-card"
                      : "h-auto rounded-[7px] px-3 py-1.5 text-[12.5px] font-medium text-muted-foreground hover:text-foreground"
                  }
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
          <div className="settings-row">
            <span className="settings-label">
              {t("Default model and effort", "기본 모델 및 에포트")}
              <small>
                {t(
                  "The default for new chats when nothing else is set.",
                  "특수 지정이 없을 때 새 대화에 적용되는 기본값입니다.",
                )}
              </small>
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
      <ModelTierSettings />
      <CustomProviderRegistry />
    </>
  );
}
