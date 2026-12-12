import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import {
  type ProviderProfile,
  p2,
  p2Available,
  requireP2,
  validVaultAlias,
} from "@/lib/p2-commands";
import type { RunnerProfile } from "@/lib/runner-profiles";
import { useEffect, useState } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
import { StatusBadge } from "./ui/status-badge";
import "./custom-provider-registry.css";

type ProfileOption = Pick<RunnerProfile, "id" | "label" | "isActive" | "accountHint" | "connected">;

export function resolveEffectiveProfile<T extends ProfileOption>({
  profiles,
  globalDefaultId,
  pinnedProfileId,
}: {
  profiles: T[];
  globalDefaultId?: string | null;
  pinnedProfileId?: string | null;
}): {
  source: "pinned" | "global" | "fallback";
  effectiveProfile: T | null;
} {
  if (pinnedProfileId) {
    const pinned = profiles.find((item) => item.id === pinnedProfileId);
    if (pinned) return { source: "pinned", effectiveProfile: pinned };
  }
  if (globalDefaultId) {
    const globalMatch = profiles.find((item) => item.id === globalDefaultId);
    if (globalMatch) return { source: "global", effectiveProfile: globalMatch };
  }
  const fallback = profiles.find((item) => item.isActive) ?? profiles[0] ?? null;
  return { source: "fallback", effectiveProfile: fallback };
}

function formatProfileOption(profile: ProfileOption): string {
  const hint = profile.accountHint ? ` (${profile.accountHint})` : "";
  const status = profile.connected ? "" : " · 로그인 필요";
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
  const { providerId, orgId = null } = props;
  const [rows, setRows] = useState<ProviderProfile[]>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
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
        if (live) setError(errorMessage(cause, "프로필을 불러오지 못했어요."));
      },
    );
    return () => {
      live = false;
    };
  }, [providerId, orgId]);

  const update = (work: () => Promise<void>) => {
    if (busy || props.disabled) return;
    setBusy(true);
    setError("");
    void attempt(
      work,
      (cause) => setError(errorMessage(cause, "프로필을 변경하지 못했어요.")),
      () => setBusy(false),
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
        setError("API 키 대신 올바른 Vault 별칭을 입력해 주세요.");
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
  if (!rows) return error ? <p role="alert">{error}</p> : null;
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
        <summary>프로필 관리</summary>
        {rows.map((row) => (
          <div className="multi-profile-row" key={row.id}>
            <span>{row.label}</span>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              disabled={disabled}
              aria-label={`${row.label} 프로필 삭제`}
              onClick={() => remove(row.id)}
            >
              삭제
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
            프로필 이름
            <Input value={label} disabled={disabled} onChange={(e) => setLabel(e.target.value)} />
          </label>
          <label className="custom-provider-field">
            프로필 Vault 별칭
            <Input value={alias} disabled={disabled} onChange={(e) => setAlias(e.target.value)} />
          </label>
          <Button type="submit" variant="outline" size="sm" disabled={disabled || !label.trim()}>
            프로필 추가
          </Button>
        </form>
      </details>
      {error && <p role="alert">{error}</p>}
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
  if (!profiles.length) return null;

  const resolution = resolveEffectiveProfile({ profiles, globalDefaultId, pinnedProfileId });
  const pinnedLabel = scopeKind === "bot" ? "봇 고정 프로필" : "세션 고정 프로필";
  const effectiveLabel = resolution.effectiveProfile ? resolution.effectiveProfile.label : "미선택";
  const sourceLabel = resolution.source === "pinned" ? "고정 적용" : "전역 기본";

  return (
    <section className="multi-profile-switcher" aria-label={`${runner} 멀티 프로필 전환`}>
      <div className="multi-profile-row">
        <div className="multi-profile-field">
          <span>전역 기본 프로필</span>
          <Select
            label={`${runner} 전역 기본 프로필`}
            value={
              globalDefaultId ?? profiles.find((item) => item.isActive)?.id ?? profiles[0]?.id ?? ""
            }
            disabled={disabled || !onSelectGlobal}
            onValueChange={(value) => onSelectGlobal?.(value)}
            options={profiles.map((item) => ({
              value: item.id,
              label: formatProfileOption(item),
            }))}
          />
        </div>

        {onSelectPinned && (
          <div className="multi-profile-field">
            <span>{pinnedLabel}</span>
            <Select
              label={`${runner} ${pinnedLabel}`}
              value={pinnedProfileId ?? ""}
              disabled={disabled}
              onValueChange={(value) => onSelectPinned(value || null)}
              options={[
                { value: "", label: "전역 기본 따름" },
                ...profiles.map((item) => ({
                  value: item.id,
                  label: formatProfileOption(item),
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
          전역 기본 프로필 변경은 새 실행부터 적용되며, 실행 중인 세션({runningCount}개)은 중단되지
          않아요.
        </span>
      </div>
    </section>
  );
}
