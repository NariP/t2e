import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { useDirectory } from "@/features/organizations/store";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { orgName } from "@/lib/orgs";
import { publishOnSuccess, signals } from "@/lib/signals";
import { useAction } from "@/lib/use-action";
import { invoke } from "@tauri-apps/api/core";
import { Plus, Star, Unlink } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { Select } from "./ui/select";
import { notify } from "./ui/toast";
import { useWorkbench } from "./workbench";

type Choice = { org: string; profileId: string };
type ProfileRow = Choice & {
  paused: boolean;
  label: string;
  profileName?: string;
  account?: string | null;
};
type Profiles = {
  profiles: ProfileRow[];
  defaultProfile: Choice | null;
  defaultHidden?: boolean;
  organizations: Record<string, string>;
  show?: string;
};
const key = ({ org, profileId }: Choice) => JSON.stringify([org, profileId]);

function profileCountLabel(t: Text, count: number) {
  if (!count) return t("Not connected", "연결 없음");
  if (count === 1) return t("1 connected", "{count}개 연결됨", { count });
  return t("{count} connected", "{count}개 연결됨", { count });
}

function selection(t: Text, data: Profiles, org: string) {
  const rows = data.profiles.filter((p) => !org || p.org === org);
  const saved = org ? data.organizations[org] : data.defaultProfile?.profileId;
  const owner = org || data.defaultProfile?.org;
  const current = rows.find((p) => p.org === owner && p.profileId === saved);
  const active = rows.filter((p) => !p.paused);
  let label = t("Choose profile", "프로필 선택");
  if (saved && !current) label = t("Disconnected · Choose again", "연결 해제됨 · 다시 선택");
  else if (current?.paused) label = t("Paused · Choose again", "일시정지됨 · 다시 선택");
  else if (!org && data.defaultHidden)
    label = t("Profile of a hidden organization", "숨긴 조직의 프로필");
  else if (!org && active[0])
    label = t("Auto · {profile}", "자동 · {profile}", { profile: active[0].label });
  else if (rows.length === 1 && active[0]) label = active[0].label;
  return { active, label, current };
}

export function LinkProfiles({ org, onSelected }: { org?: string; onSelected?: () => void }) {
  const t = useText();
  const { open } = useWorkbench();
  const { directory } = useDirectory();
  const [data, setData] = useState<Profiles>();
  const { busy, error, run: execute, setError } = useAction("");
  const revision = useRef(0);
  const reloadRef = useRef<() => void>(() => {});
  useEffect(() => {
    const reload = () => {
      revision.current += 1;
      const current = revision.current;
      void attempt(
        async () => {
          const value = await invoke<Profiles>("chrome_link_settings");
          if (current === revision.current) {
            setData(value);
            setError("");
          }
        },
        (e) => {
          if (current === revision.current)
            setError(
              errorMessage(e, {
                en: "Could not load Chrome profiles.",
                ko: "Chrome 프로필을 불러오지 못했어요.",
              }),
            );
        },
      );
    };
    reloadRef.current = reload;
    reload();
    const offSettings = signals.settingsChange.on(reload);
    const offGuide = signals.guideChange.on(reload);
    const offProfile = signals.profileSync.on(reload);
    return () => {
      revision.current += 1;
      offSettings();
      offGuide();
      offProfile();
    };
  }, [setError]);

  const change = (scopeOrg: string, choice: Choice) => {
    if (busy) return;
    void execute(
      async () => {
        const args = {
          change: {
            scope: scopeOrg ? "organization" : "global",
            org: choice.org,
            profileId: choice.profileId,
          },
        };
        const value = await publishOnSuccess(
          "chrome_link_settings",
          args,
          invoke<Profiles>("chrome_link_settings", args),
        );
        setData(value);
        setError("");
        if (value.show) notify(value.show);
        onSelected?.();
      },
      (e) =>
        errorMessage(e, {
          en: "Could not save the default profile.",
          ko: "기본 프로필을 저장하지 못했어요.",
        }),
    );
  };

  const revoke = (profile: ProfileRow) => {
    if (busy) return;
    void execute(
      async () => {
        const args = {
          organizationId: profile.org,
          profileId: profile.profileId,
        };
        await publishOnSuccess(
          "chrome_pair_revoke",
          args,
          invoke<void>("chrome_pair_revoke", args),
        );
        reloadRef.current();
      },
      (e) =>
        errorMessage(e, {
          en: "Could not disconnect Chrome.",
          ko: "Chrome 연결을 해제하지 못했어요.",
        }),
    );
  };

  const picker = (id: string) => {
    if (!data) return null;
    const { active, label, current } = selection(t, data, id);
    if (onSelected && !active.length) return null;
    const ariaTitle = id ? orgName(id) : t("Links without an organization", "조직이 없는 링크");
    const title = id
      ? orgName(id)
      : t("Default profile for chats without an organization", "조직이 없는 대화의 기본 프로필");
    const hasSelection = !onSelected && current && !current.paused;
    const selected = hasSelection ? key(current) : "";
    const placeholder = onSelected ? t("Choose profile", "프로필 선택") : label;
    return (
      <span className="settings-row" key={id}>
        {!onSelected && (
          <span className="settings-label">
            {title}
            {!id && (
              <small>
                {t(
                  "Used to open links with no organization, such as from Today.",
                  "오늘(Today) 등 특정 조직이 지정되지 않은 링크를 열 때 사용합니다.",
                )}
              </small>
            )}
          </span>
        )}
        <Select
          label={t("{name} Chrome profile", "{name} Chrome 프로필", { name: ariaTitle })}
          value={selected}
          disabled={busy || !active.length}
          options={[
            { value: "", label: placeholder, disabled: true },
            ...active.map((p) => ({ value: key(p), label: p.label })),
          ]}
          onValueChange={(value) => {
            const choice = active.find((p) => key(p) === value);
            if (choice) change(id, choice);
          }}
        />
      </span>
    );
  };

  if (onSelected) {
    return (
      <span>
        {picker(org || "")}
        <Button variant="outline" onClick={() => open("chrome", org || undefined)}>
          {t("Connect Chrome", "Chrome 연결")}
        </Button>
        <ErrorLine>{error}</ErrorLine>
      </span>
    );
  }

  const orgMap = new Map((directory?.organizations ?? []).map((o) => [o.id, o]));
  const profileOrgs = data?.profiles.map((p) => p.org) ?? [];
  const orgIds = [...new Set([...orgMap.keys(), ...profileOrgs])];

  return (
    <section className="settings-section">
      <div className="settings-group-head">
        <div className="settings-head-group">
          <h3>{t("Chrome profiles (by organization)", "Chrome 프로필 (조직별 연결)")}</h3>
          <p className="settings-hint">
            {t(
              "Connect several Chrome profiles for each organization. Links open in the ★ default link profile unless the chat names another.",
              "조직별로 여러 크롬 프로필을 연결합니다. 채팅에서 따로 언급하지 않으면 ★ 기본 링크용 프로필로 열립니다.",
            )}
          </p>
        </div>
      </div>
      <div className="flex flex-col gap-3">
        {orgIds.map((id) => {
          const items = (data?.profiles ?? []).filter((p) => p.org === id);
          const defaultId = data?.organizations[id];
          const orgInfo = orgMap.get(id);
          const countLabel = profileCountLabel(t, items.length);
          return (
            <div className="settings-card overflow-hidden" key={id}>
              <div className="flex items-center justify-between gap-3 rounded-t-xl bg-secondary/50 px-4 py-2.5">
                <span className="inline-flex items-center gap-2 text-[13.5px] font-semibold">
                  <span
                    className="size-2 shrink-0 rounded-full bg-muted-foreground"
                    style={orgInfo?.color ? { backgroundColor: orgInfo.color } : undefined}
                    aria-hidden="true"
                  />
                  <span>{orgInfo?.name ?? orgName(id)}</span>
                  <span className="text-xs font-normal text-muted-foreground">{countLabel}</span>
                </span>
                <Button variant="outline" size="xs" onClick={() => open("chrome", id)}>
                  <Plus size={13} />
                  {t("Add profile", "프로필 추가")}
                </Button>
              </div>
              {items.length ? (
                items.map((item) => {
                  const isDefault =
                    defaultId === item.profileId || (!defaultId && items.length === 1);
                  const name = item.profileName || item.label;
                  const defaultLinkLabel = isDefault
                    ? t("Default for links", "기본 링크용")
                    : t("Make default for links", "기본 링크용으로 지정");
                  const meta = [item.profileId, item.account].filter(Boolean).join(" · ");
                  return (
                    <div className="settings-row" key={`${item.org}:${item.profileId}`}>
                      <div className="settings-label">
                        <span className="inline-flex flex-wrap items-center gap-1.5">
                          <span>{name}</span>
                          {isDefault && (
                            <span className="settings-pill is-brand">
                              {t("★ Default for links", "★ 기본 링크용")}
                            </span>
                          )}
                          <span className={item.paused ? "settings-pill" : "settings-pill is-ok"}>
                            {item.paused ? t("Paused", "일시정지") : t("Connected", "연결됨")}
                          </span>
                        </span>
                        {meta && <small>{meta}</small>}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          className={
                            isDefault
                              ? "settings-icon-star is-active disabled:opacity-100"
                              : "text-muted-foreground"
                          }
                          disabled={busy || item.paused || isDefault}
                          aria-label={defaultLinkLabel}
                          title={defaultLinkLabel}
                          onClick={() => change(id, item)}
                        >
                          <Star />
                        </Button>
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="ghost"
                          className="settings-icon-danger"
                          disabled={busy}
                          aria-label={t("Disconnect {name}", "{name} 연결 해제", { name })}
                          title={t("Disconnect {name}", "{name} 연결 해제", { name })}
                          onClick={() => revoke(item)}
                        >
                          <Unlink />
                        </Button>
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="settings-row">
                  <p className="settings-hint">
                    {t("No connected Chrome profiles.", "연결된 Chrome 프로필이 없어요.")}
                  </p>
                </div>
              )}
            </div>
          );
        })}
        {data && <div className="settings-card">{picker("")}</div>}
      </div>
      <ErrorLine>{error}</ErrorLine>
    </section>
  );
}
