import {
  Avatar,
  AvatarBadge,
  AvatarFallback,
  AvatarGroup,
  avatarInitials,
} from "@/components/ui/avatar";
import type { Button } from "@/components/ui/button";
import type { Text } from "@/features/organizations/language";
import type { HideSettings } from "@/lib/hide-mode";
import {
  type RunnerProfilesStatus,
  displayProfileMeta,
  filterVisibleProfiles,
} from "@/lib/runner-profiles";
import { textFor } from "@/lib/translation";
import { type ComponentType, useId } from "react";
import { type EnginesStatus, type RunnerId, runnerChoices } from "./model";

type Account = { id: string; hint: string };

export function providerChoices(
  engines: EnginesStatus | null,
  profiles: RunnerProfilesStatus | null,
  hide: HideSettings,
  t: Text,
) {
  return runnerChoices.map((choice) => {
    const engine = engines?.[choice.id];
    const provider = profiles?.providers?.[choice.id];
    const entries = provider?.profiles ?? [];
    const accounts = filterVisibleProfiles(entries, hide)
      .filter((profile) => profile.connected)
      .map((profile) => {
        const info = displayProfileMeta(profile, hide, t);
        const hint = info.accountHint?.trim() || info.label?.trim() || choice.name;
        return { id: profile.id, hint };
      });
    if (!accounts.length && engine?.subscription) {
      const hint = engine.accountHint?.trim() || engine.activeProfileLabel?.trim();
      const masked = hide.on && hide.orgs.length > 0;
      accounts.push({
        id: engine.activeProfileId ?? choice.id,
        hint: masked ? choice.name : hint || choice.name,
      });
    }
    const knownInstall = engine?.installed !== undefined || provider?.installed !== undefined;
    const installed = knownInstall ? Boolean(engine?.installed || provider?.installed) : true;
    return { ...choice, accounts, signedIn: accounts.length > 0, installed };
  });
}

type Choice = ReturnType<typeof providerChoices>[number];

function missingAccountLabel(installed: boolean, ko: boolean) {
  const t = (en: string, koText: string) => (ko ? koText : en);
  if (!installed) return t("Install CLI", "설치 필요");
  return t("Sign in", "로그인 필요");
}

function ProfileStatus({
  accounts,
  installed,
  ko,
  id,
}: { accounts: Account[]; installed: boolean; ko: boolean; id: string }) {
  const t = textFor(ko ? "ko" : "en");
  const [first] = accounts;
  if (!first) {
    return (
      <span id={id} className="guide-provider-status">
        {missingAccountLabel(installed, ko)}
      </span>
    );
  }
  const avatars = accounts.slice(0, 3).map(({ id, hint }, index) => (
    <Avatar size="sm" key={id}>
      <AvatarFallback aria-hidden="true">{avatarInitials(hint)}</AvatarFallback>
      <AvatarBadge>
        {index === 0 && <span className="sr-only">{t("Signed in", "로그인됨")}</span>}
      </AvatarBadge>
    </Avatar>
  ));
  const multiple = accounts.length > 1;
  const count = t("{count} profiles", "{count}개 프로필", { count: accounts.length });
  return (
    <span id={id} className="guide-avatar-pill" title={accounts.map(({ hint }) => hint).join(", ")}>
      {multiple ? <AvatarGroup>{avatars}</AvatarGroup> : avatars}
      <span className="guide-avatar-hint">{multiple ? count : first.hint}</span>
    </span>
  );
}

type Props = {
  choices: Choice[];
  selected: RunnerId | null;
  disabled: boolean;
  ko: boolean;
  button: typeof Button;
  providerIcon?: ComponentType<{ provider: RunnerId }>;
  onSelect: (choice: Choice) => void;
};

export function ProviderCards({
  choices,
  selected,
  disabled,
  ko,
  button: Action,
  providerIcon: ProviderIcon,
  onSelect,
}: Props) {
  const t = (en: string, koText: string) => (ko ? koText : en);
  const prefix = useId();
  if (!choices.length) return <output>{t("Loading…", "불러오는 중…")}</output>;
  return (
    <div className="guide-providers">
      {choices.map((choice) => {
        const statusId = `${prefix}-${choice.id}`;
        return (
          <Action
            key={choice.id}
            variant="outline"
            aria-label={choice.name}
            aria-pressed={selected === choice.id}
            aria-describedby={statusId}
            disabled={disabled}
            onClick={() => onSelect(choice)}
          >
            {ProviderIcon && <ProviderIcon provider={choice.id} />}
            <span>{choice.name}</span>
            <ProfileStatus
              accounts={choice.accounts}
              installed={choice.installed}
              ko={ko}
              id={statusId}
            />
          </Action>
        );
      })}
    </div>
  );
}
