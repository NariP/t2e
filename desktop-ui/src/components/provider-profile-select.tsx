import { AgentMark } from "@/components/agent-mark";
import { Avatar, AvatarBadge, AvatarFallback, avatarInitials } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { appToast, notifyFailure } from "@/components/ui/toast";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { useHide } from "@/lib/hide-mode";
import { PROVIDERS, type Provider, providerName } from "@/lib/providers";
import {
  type RunnerProfile,
  activateRunnerProfile,
  displayProfileMeta,
  runnerProfileSelection,
  useRunnerProfiles,
} from "@/lib/runner-profiles";
import { signals } from "@/lib/signals";
import { Check } from "lucide-react";
import { useState } from "react";
import "./provider-profile-select.css";

type Props = {
  provider: Provider;
  label?: string;
  disabled?: boolean;
  pinnedProfileId?: string | null;
  onChooseRunner?: () => void;
  onChangeProvider: (provider: Provider) => void;
  onSelectPinnedProfile?: (profileId: string | null) => void;
  onFollowTable?: () => void;
};

function ProfileAvatar({
  meta,
  connected,
}: {
  meta: ReturnType<typeof displayProfileMeta>;
  connected: boolean;
}) {
  const hint = meta.accountHint?.trim() || meta.label.trim();
  return (
    <Avatar size="sm" aria-hidden="true">
      <AvatarFallback>{avatarInitials(hint)}</AvatarFallback>
      {connected && <AvatarBadge />}
    </Avatar>
  );
}

async function switchRunnerProfile(
  runner: Provider,
  profile: RunnerProfile | undefined,
  onPin: Props["onSelectPinnedProfile"],
  t: Text,
) {
  if (onPin) {
    onPin(profile && !profile.isActive ? profile.id : null);
    return;
  }
  if (!profile || profile.isActive) return;
  await activateRunnerProfile({ runner, profileId: profile.id });
  appToast.success(
    t("Switched the {runner} profile.", "{runner} 프로필을 전환했어요.", {
      runner: providerName(runner, true),
    }),
  );
}

export function ProviderProfileSelect({
  provider,
  label,
  disabled = false,
  pinnedProfileId,
  onChooseRunner,
  onChangeProvider,
  onSelectPinnedProfile,
  onFollowTable,
}: Props) {
  const t = useText();
  const shownLabel = label ?? t("Runner", "실행기");
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const { status } = useRunnerProfiles();
  const hide = useHide();
  const groups = PROVIDERS.map((runner) => ({
    runner,
    name: providerName(runner, true),
    ...runnerProfileSelection(status?.providers?.[runner], hide, pinnedProfileId),
  }));
  const current = groups.find((group) => group.runner === provider);
  const profile = current?.effectiveProfile;
  const name = providerName(provider, true);
  const shown = profile && displayProfileMeta(profile, hide, t);
  const title = shown ? `${name} · ${shown.label}` : name;
  const blocked = disabled || switching;

  async function choose(runner: Provider, item?: RunnerProfile) {
    if (blocked) return;
    setSwitching(true);
    await attempt(
      async () => {
        await switchRunnerProfile(runner, item, onSelectPinnedProfile, t);
        onChooseRunner?.();
        if (runner !== provider) onChangeProvider(runner);
        setOpen(false);
      },
      (cause) =>
        notifyFailure("runner-profile-switch", cause, {
          en: "Could not switch the profile.",
          ko: "프로필을 전환하지 못했어요.",
        }),
      () => setSwitching(false),
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="provider-profile-trigger"
          aria-label={`${shownLabel}: ${name}`}
          aria-description={shown?.label}
          title={title}
          disabled={blocked}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              setOpen(true);
            }
          }}
        >
          <AgentMark provider={provider} />
          {profile && shown && <ProfileAvatar meta={shown} connected={profile.connected} />}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="provider-profile-popover"
        aria-label={t("Runners and profiles", "실행기 및 프로필")}
        side="top"
        align="start"
        sideOffset={10}
        collisionPadding={12}
      >
        {groups.map(({ runner, name, profiles, effectiveProfile, pinned }) => (
          <section key={runner} aria-label={name}>
            <h3>{name}</h3>
            {profiles.length === 0 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="provider-profile-option"
                aria-pressed={runner === provider}
                disabled={blocked}
                onClick={() => void choose(runner)}
              >
                <AgentMark provider={runner} />
                <span className="provider-profile-meta">{name}</span>
                {runner === provider && <Check size={14} />}
              </Button>
            )}
            {profiles.map((item) => {
              const meta = displayProfileMeta(item, hide, t);
              const selected = runner === provider && item === effectiveProfile;
              return (
                <Button
                  key={item.id}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="provider-profile-option"
                  aria-pressed={selected}
                  disabled={blocked}
                  onClick={() => void choose(runner, item)}
                >
                  <AgentMark provider={runner} />
                  <ProfileAvatar meta={meta} connected={item.connected} />
                  <span className="provider-profile-meta">
                    <span>{meta.label}</span>
                    {meta.accountHint && <small>{meta.accountHint}</small>}
                  </span>
                  {!item.connected && <small>{t("Sign-in needed", "로그인 필요")}</small>}
                  {item.isActive && <small>{t("Active", "활성")}</small>}
                  {selected && pinned && <small>{t("Pinned", "고정")}</small>}
                  {selected && <Check size={14} />}
                </Button>
              );
            })}
          </section>
        ))}
        {onFollowTable && (
          <Button
            type="button"
            variant="link"
            size="xs"
            disabled={blocked}
            onClick={() => {
              onFollowTable();
              setOpen(false);
            }}
          >
            {t("Go back to the tier table", "등급표대로 되돌리기")}
          </Button>
        )}
        <Button
          type="button"
          variant="link"
          size="xs"
          disabled={switching}
          onClick={() => {
            signals.settingsTab.send("agents");
            setOpen(false);
          }}
        >
          {t("Add profile · Manage sign-ins…", "프로필 추가 · 로그인 관리…")}
        </Button>
      </PopoverContent>
    </Popover>
  );
}
