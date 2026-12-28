import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { useDisplayLanguage, useText } from "@/features/organizations/language";
import { errorMessage } from "@/lib/error-text";
import { useHide } from "@/lib/hide-mode";
import { useHostEvent } from "@/lib/host-events";
import { PROVIDERS, providerName } from "@/lib/providers";
import { displayProfileMeta, useRunnerProfiles } from "@/lib/runner-profiles";
import { signals } from "@/lib/signals";
import { useAction } from "@/lib/use-action";
import { call, nativeWorkspace } from "@/lib/workspace";
import { useEffectEvent, useState } from "react";
import presets from "../../../src-tauri/declarations/mcp-presets.json" with { type: "json" };

const preset = presets.find((item) => item.id === "figma");
const supportedProviders = PROVIDERS.filter((provider) => preset?.runners.includes(provider));

export function FigmaConnectionPanel() {
  const t = useText();
  const language = useDisplayLanguage();
  const labels: Record<string, string> = {
    connected: t("Connected", "연결 확인"),
    authenticated: t("Signed in · Tool calls unverified", "로그인 확인 · 도구 호출 미검증"),
    login_required: t("Sign-in needed", "로그인 필요"),
    configured: t("Registered · Authentication needs checking", "등록됨 · 인증 확인 필요"),
    disabled: t("Connection off", "연결 꺼짐"),
    missing: t("Not registered", "미등록"),
    unknown: t("Could not verify", "확인하지 못함"),
  };
  const [status, setStatus] = useState<Record<string, string> | null>(null);
  const { busy, error, run: execute } = useAction("");
  const hide = useHide();
  const { status: profilesStatus } = useRunnerProfiles();
  async function run(work: () => Promise<void>) {
    await execute(work, (e) =>
      errorMessage(e, t("The vault action couldn't be completed.", "금고 작업을 마치지 못했어요.")),
    );
  }
  const refresh = async () => {
    setStatus(await call("mcp_preset_status", { id: preset?.id }));
  };
  const onProfileChange = useEffectEvent(() => {
    if (status !== null && nativeWorkspace && !busy) {
      void run(refresh);
    }
  });
  signals.runnerProfilesChange.useOn(onProfileChange);
  useHostEvent("t2e:runner-profiles-changed", onProfileChange);
  const profileBadgeFor = (provider: (typeof supportedProviders)[number]) => {
    const group = profilesStatus?.providers?.[provider];
    const active =
      group?.profiles?.find((item) => item.id === group.activeProfileId || item.isActive) ?? null;
    return active ? displayProfileMeta(active, hide, t).label : null;
  };
  if (!preset) return null;
  const service = preset.names[language];
  return (
    <div className="figma-connection">
      <h3>{t("Agent connection", "에이전트 연결")}</h3>
      <p>
        {t(
          "{service} uses the connection registered in the active Claude Code or Codex profile. Switching profiles checks the new profile’s connection.",
          "현재 활성화된 Claude Code·Codex 프로필에 등록된 {service} 연결을 사용합니다. 프로필을 바꾸면 해당 프로필의 연결 상태로 다시 확인합니다.",
          { service },
        )}
      </p>
      <Button
        variant="outline"
        disabled={!nativeWorkspace || busy}
        onClick={() => void run(refresh)}
      >
        {t("Check connection", "연결 상태 확인")}
      </Button>
      {supportedProviders.map((provider) => {
        const activeLabel = profileBadgeFor(provider);
        return (
          <div className="figma-provider" key={provider}>
            <div className="inline-flex items-center gap-2">
              <strong>{providerName(provider, true)}</strong>
              {activeLabel && (
                <Badge variant="outline" asChild>
                  <small>{activeLabel}</small>
                </Badge>
              )}
            </div>
            <span>{labels[status?.[provider] || ""] || t("Not checked yet", "확인 전")}</span>
            <Button
              size="sm"
              variant="outline"
              disabled={!nativeWorkspace || busy}
              onClick={() =>
                void run(async () => {
                  setStatus(
                    await call("login_mcp_preset", {
                      id: preset.id,
                      provider,
                    }),
                  );
                })
              }
            >
              {t("Sign in", "로그인")}
            </Button>
          </div>
        );
      })}
      <p>
        {t(
          "Claude Code and Codex support {service} MCP.",
          "{service} MCP는 Claude Code·Codex에서 지원합니다.",
          { service },
        )}
      </p>
      <p>
        {t(
          "Sign in to confirm your account and permissions in the browser. After connecting, paste a {service} link into a new project chat and ask for what you need.",
          "로그인을 누르면 브라우저에서 계정과 접근 권한을 확인합니다. 연결 후 새 프로젝트 대화에서 {service} 링크를 붙여 넣어 요청하세요.",
          { service },
        )}
      </p>
      <ErrorLine>{error}</ErrorLine>
    </div>
  );
}
