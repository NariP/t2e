import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { errorMessage } from "@/lib/error-text";
import {
  type ProviderProfile,
  p2,
  p2Available,
  requireP2,
  validVaultAlias,
} from "@/lib/p2-commands";
import { type RunnerProfile, resolveEffectiveProfile } from "@/lib/runner-profiles";
import { useAction } from "@/lib/use-action";
import { useEffect, useState } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { StatusBadge } from "./ui/status-badge";
import "./custom-provider-registry.css";

type ProfileOption = Pick<RunnerProfile, "id" | "label" | "isActive" | "accountHint" | "connected">;

export { resolveEffectiveProfile };

function formatProfileOption(t: Text, profile: ProfileOption): string {
  const hint = profile.accountHint ? ` (${profile.accountHint})` : "";
  const status = profile.connected ? "" : ` · ${t("Sign-in needed", "로그인 필요")}`;
  return `${profile.label}${hint}${status}`;
}

type SwitchProps = {
  runner: string;
  profiles?: ProfileOption[];
  providerId?: string;
  orgId?: string | null;
  globalDefaultId?: string | null;
  pinnedProfileId?: string | null;
  scopeKind?: "bot" | "session";
  runningCount?: number;
  disabled?: boolean;
  onSelectGlobal?: (profileId: string) => void;
  onSelectPinned?: (profileId: string | null) => void;
};

export function MultiProfileSwitcher(props: SwitchProps) {
  if (
    !p2Available() ||
    props.onSelectGlobal ||
    props.onSelectPinned ||
    (!props.providerId && props.profiles)
  ) {
    return <ProfileControls {...props} />;
  }
  const providerId = props.providerId ?? props.runner;
  return (
    <LiveProfiles
      {...props}
      key={JSON.stringify([providerId, props.orgId])}
      providerId={providerId}
    />
  );
}

function LiveProfiles(props: SwitchProps & { providerId: string }) {
  const t = useText();
  const { providerId, orgId = null } = props;
  const [rows, setRows] = useState<ProviderProfile[]>();
  const { busy, error, run: execute, setError } = useAction("");
  const [count, setCount] = useState(props.runningCount);
  const [label, setLabel] = useState("");
  const [alias, setAlias] = useState("");
  useEffect(() => {
    let live = true;
    void p2.customProviderProfilesList(providerId, orgId).then(
      (list) => {
        if (live) setRows(list);
      },
      (cause) => {
        if (live)
          setError(
            errorMessage(cause, {
              en: "Could not load profiles.",
              ko: "프로필을 불러오지 못했어요.",
            }),
          );
      },
    );
    return () => {
      live = false;
    };
  }, [setError, providerId, orgId]);

  const update = (work: () => Promise<void>) => {
    if (busy || props.disabled) return;
    void execute(work, (cause) =>
      errorMessage(cause, t("Could not change the profile.", "프로필을 변경하지 못했어요.")),
    );
  };
  const switchDefault = (id: string) =>
    update(async () => {
      const result = requireP2(await p2.customProviderProfileSwitch(providerId, id, orgId));
      setRows((current) =>
        current?.map((item) => ({ ...item, isActive: item.id === result.activeProfileId })),
      );
      setCount(result.runningSessionsUnaffected);
    });
  const reload = async () =>
    setRows(requireP2(await p2.customProviderProfilesList(providerId, orgId)));
  const add = () =>
    update(async () => {
      if (alias.trim() && !validVaultAlias(alias.trim())) {
        setError(
          t(
            "Enter a valid Vault alias instead of an API key.",
            "API 키 대신 올바른 Vault 별칭을 입력해 주세요.",
          ),
        );
        return;
      }
      requireP2(
        await p2.customProviderProfileAdd({
          providerId,
          orgId,
          id: crypto.randomUUID(),
          label: label.trim(),
          vaultKeyAlias: alias.trim(),
        }),
      );
      setLabel("");
      setAlias("");
      await reload();
    });
  const remove = (id: string) =>
    update(async () => {
      requireP2(await p2.customProviderProfileDelete(providerId, id, orgId));
      await reload();
    });
  const disabled = busy || props.disabled;
  if (!rows) return <ErrorLine>{error}</ErrorLine>;
  return (
    <>
      <ProfileControls
        {...props}
        profiles={rows.map((row) => ({ ...row, accountHint: row.vaultKeyAlias, connected: true }))}
        globalDefaultId={rows.find((row) => row.isActive)?.id ?? null}
        onSelectGlobal={switchDefault}
        disabled={disabled}
        runningCount={count}
      />
      <details>
        <summary>{t("Manage profiles", "프로필 관리")}</summary>
        {rows.map((row) => (
          <div className="multi-profile-row" key={row.id}>
            <span>{row.label}</span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={disabled}
              aria-label={t("Delete {label} profile", "{label} 프로필 삭제", { label: row.label })}
              onClick={() => remove(row.id)}
            >
              {t("Delete", "삭제")}
            </Button>
          </div>
        ))}
        <form
          className="custom-provider-form"
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
        >
          <label className="custom-provider-field">
            {t("Profile name", "프로필 이름")}
            <Input value={label} disabled={disabled} onChange={(e) => setLabel(e.target.value)} />
          </label>
          <label className="custom-provider-field">
            {t("Profile Vault alias", "프로필 Vault 별칭")}
            <Input value={alias} disabled={disabled} onChange={(e) => setAlias(e.target.value)} />
          </label>
          <Button type="submit" variant="outline" size="sm" disabled={disabled || !label.trim()}>
            {t("Add profile", "프로필 추가")}
          </Button>
        </form>
      </details>
      <ErrorLine>{error}</ErrorLine>
    </>
  );
}

function ProfileControls({
  runner,
  profiles = [],
  globalDefaultId,
  pinnedProfileId,
  scopeKind = "session",
  runningCount = 0,
  disabled = false,
  onSelectGlobal,
  onSelectPinned,
}: SwitchProps) {
  const t = useText();
  if (!profiles.length) return null;

  const resolution = resolveEffectiveProfile({ profiles, globalDefaultId, pinnedProfileId });
  const isBot = scopeKind === "bot";
  const pinnedLabel = isBot
    ? t("Pinned bot profile", "봇 고정 프로필")
    : t("Pinned session profile", "세션 고정 프로필");
  const pinnedSelectLabel = isBot
    ? t("{runner} pinned bot profile", "{runner} 봇 고정 프로필", { runner })
    : t("{runner} pinned session profile", "{runner} 세션 고정 프로필", { runner });
  const effectiveLabel = resolution.effectiveProfile
    ? resolution.effectiveProfile.label
    : t("Not chosen", "미선택");
  const sourceLabel =
    resolution.source === "pinned" ? t("Pinned", "고정 적용") : t("Global default", "전역 기본");

  return (
    <section
      className="multi-profile-switcher"
      aria-label={t("{runner} profile switcher", "{runner} 멀티 프로필 전환", { runner })}
    >
      <div className="multi-profile-row">
        <div className="multi-profile-field">
          <span>{t("Global default profile", "전역 기본 프로필")}</span>
          <Select
            label={t("{runner} global default profile", "{runner} 전역 기본 프로필", { runner })}
            value={
              globalDefaultId ?? profiles.find((item) => item.isActive)?.id ?? profiles[0]?.id ?? ""
            }
            disabled={disabled || !onSelectGlobal}
            onValueChange={(value) => onSelectGlobal?.(value)}
            options={profiles.map((item) => ({
              value: item.id,
              label: formatProfileOption(t, item),
            }))}
          />
        </div>

        {onSelectPinned && (
          <div className="multi-profile-field">
            <span>{pinnedLabel}</span>
            <Select
              label={pinnedSelectLabel}
              value={pinnedProfileId ?? ""}
              disabled={disabled}
              onValueChange={(value) => onSelectPinned(value || null)}
              options={[
                { value: "", label: t("Follow global default", "전역 기본 따름") },
                ...profiles.map((item) => ({
                  value: item.id,
                  label: formatProfileOption(t, item),
                })),
              ]}
            />
          </div>
        )}
      </div>

      <div className="multi-profile-footer">
        <StatusBadge tone={resolution.source === "pinned" ? "info" : "neutral"}>
          {sourceLabel}: {effectiveLabel}
        </StatusBadge>
        <span>
          {runningCount === 1
            ? t(
                "A new global default profile applies from the next run; the running session (1) isn't interrupted.",
                "전역 기본 프로필 변경은 새 실행부터 적용되며, 실행 중인 세션({count}개)은 중단되지 않아요.",
                { count: runningCount },
              )
            : t(
                "A new global default profile applies from the next run; running sessions ({count}) aren't interrupted.",
                "전역 기본 프로필 변경은 새 실행부터 적용되며, 실행 중인 세션({count}개)은 중단되지 않아요.",
                { count: runningCount },
              )}
        </span>
      </div>
    </section>
  );
}
