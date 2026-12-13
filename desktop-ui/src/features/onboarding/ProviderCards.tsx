import { Avatar, AvatarBadge, AvatarFallback, AvatarGroup } from "@/components/ui/avatar";
import type { Button } from "@/components/ui/button";
import type { HideSettings } from "@/lib/hide-mode";
import {
  type RunnerProfilesStatus,
  displayProfileMeta,
  filterVisibleProfiles,
} from "@/lib/runner-profiles";
import { type ComponentType, useId } from "react";
import { type EnginesStatus, type RunnerId, runnerChoices } from "./model";

type Account = { id: string; hint: string };

export function providerChoices(
  engines: EnginesStatus | null,
  profiles: RunnerProfilesStatus | null,
  hide: HideSettings,
) {
  return runnerChoices.map((choice) => {
    const engine = engines?.[choice.id];
    const entries = profiles?.providers?.[choice.id]?.profiles ?? [];
    const accounts = filterVisibleProfiles(entries, hide)
      .filter((profile) => profile.connected)
      .map((profile) => {
        const info = displayProfileMeta(profile, hide);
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
    return { ...choice, accounts, signedIn: accounts.length > 0 };
  });
}

type Choice = ReturnType<typeof providerChoices>[number];

function initials(hint: string) {
  const [first = "", second] = hint.split(/\s+/u);
  const letters = second
    ? [Array.from(first)[0], Array.from(second)[0]]
    : Array.from(first).slice(0, 2);
  return letters.join("").toUpperCase();
}

function ProfileStatus({ accounts, ko, id }: { accounts: Account[]; ko: boolean; id: string }) {
  const [first] = accounts;
  if (!first)
    return (
      <span id={id} className="guide-provider-status">
        {ko ? "로그인 필요" : "Sign in"}
      </span>
    );
  const avatars = accounts.slice(0, 3).map(({ id, hint }, index) => (
    <Avatar size="sm" key={id}>
      <AvatarFallback aria-hidden="true">{initials(hint)}</AvatarFallback>
      <AvatarBadge>
        {index === 0 && <span className="sr-only">{ko ? "로그인됨" : "Signed in"}</span>}
      </AvatarBadge>
    </Avatar>
  ));
  const multiple = accounts.length > 1;
  const count = ko ? `${accounts.length}개 프로필` : `${accounts.length} profiles`;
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
  const prefix = useId();
  if (!choices.length) return <output>{ko ? "불러오는 중…" : "Loading…"}</output>;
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
            <ProfileStatus accounts={choice.accounts} ko={ko} id={statusId} />
          </Action>
        );
      })}
    </div>
  );
}
