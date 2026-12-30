import type { Button } from "@/components/ui/button";
import type { Text } from "@/features/organizations/language";
import type { HideSettings } from "@/lib/hide-mode";
import {
  type RunnerProfilesStatus,
  displayProfileMeta,
  filterVisibleProfiles,
} from "@/lib/runner-profiles";
import { textFor } from "@/lib/translation";
import { LoaderCircle } from "lucide-react";
import { type ComponentType, useId } from "react";
import { type EnginesStatus, type RunnerId, runnerChoices } from "./model";

type Account = { id: string; label: string; email: string };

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
        return {
          id: profile.id,
          label: info.label?.trim() || choice.name,
          email: info.accountHint?.trim() ?? "",
        };
      });
    if (!accounts.length && engine?.subscription) {
      const masked = hide.on && hide.orgs.length > 0;
      accounts.push({
        id: engine.activeProfileId ?? choice.id,
        label: (!masked && engine.activeProfileLabel?.trim()) || choice.name,
        email: masked ? "" : (engine.accountHint?.trim() ?? ""),
      });
    }
    const knownInstall = engine?.installed !== undefined || provider?.installed !== undefined;
    const installed = knownInstall ? Boolean(engine?.installed || provider?.installed) : true;
    return { ...choice, accounts, signedIn: accounts.length > 0, installed };
  });
}

type Choice = ReturnType<typeof providerChoices>[number];

function missingAccountLabel(installed: boolean, language: "en" | "ko") {
  const t = textFor(language);
  if (!installed) return t("Install CLI", "설치 필요");
  return t("Sign in", "로그인 필요");
}

const DOT = "size-[7px] shrink-0 rounded-full bg-success";

function ProfileStatus({
  accounts,
  installed,
  busy,
  language,
  id,
}: { accounts: Account[]; installed: boolean; busy: boolean; language: "en" | "ko"; id: string }) {
  const t = textFor(language);
  const [first] = accounts;
  if (busy)
    return (
      <span id={id} className="guide-provider-status gap-1 text-foreground">
        <LoaderCircle className="size-3.5 animate-spin text-ring motion-reduce:animate-none" />
        {t("Signing in", "로그인 중")}
      </span>
    );
  if (!first) {
    return (
      <span id={id} className="guide-provider-status">
        {missingAccountLabel(installed, language)}
      </span>
    );
  }
  const multiple = accounts.length > 1;
  const count = t("{count} profiles", "{count}개 프로필", { count: accounts.length });
  const names = accounts.map(({ email, label }) => email || label);
  return (
    <span id={id} className="guide-provider-account" title={names.join(", ")}>
      <span className="flex items-center gap-1.5 font-medium text-foreground">
        <span className={DOT} />
        <span className="sr-only">{t("Signed in", "로그인됨")}</span>
        <span className="truncate">{multiple ? count : first.label}</span>
      </span>
      {!multiple && first.email && <span className="guide-provider-email">{first.email}</span>}
    </span>
  );
}

type Props = {
  choices: Choice[];
  selected: RunnerId | null;
  busy: RunnerId | null;
  disabled: boolean;
  language: "en" | "ko";
  button: typeof Button;
  providerIcon?: ComponentType<{ provider: RunnerId }>;
  onSelect: (choice: Choice) => void;
};

export function ProviderCards({
  choices,
  selected,
  busy,
  disabled,
  language,
  button: Action,
  providerIcon: ProviderIcon,
  onSelect,
}: Props) {
  const t = textFor(language);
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
            aria-pressed={busy ? busy === choice.id : selected === choice.id}
            aria-describedby={statusId}
            className={busy === choice.id ? "disabled:opacity-100" : undefined}
            disabled={disabled}
            onClick={() => onSelect(choice)}
          >
            {ProviderIcon && <ProviderIcon provider={choice.id} />}
            <span>{choice.name}</span>
            <ProfileStatus
              accounts={choice.accounts}
              installed={choice.installed}
              busy={busy === choice.id}
              language={language}
              id={statusId}
            />
          </Action>
        );
      })}
    </div>
  );
}
