import { ErrorLine } from "@/components/ui/error-line";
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

function selection(data: Profiles, org: string) {
  const rows = data.profiles.filter((p) => !org || p.org === org);
  const saved = org ? data.organizations[org] : data.defaultProfile?.profileId;
  const owner = org || data.defaultProfile?.org;
  const current = rows.find((p) => p.org === owner && p.profileId === saved);
  const active = rows.filter((p) => !p.paused);
  let label = "프로필 선택";
  if (saved && !current) label = "연결 해제됨 · 다시 선택";
  else if (current?.paused) label = "일시정지됨 · 다시 선택";
  else if (!org && data.defaultHidden) label = "숨긴 조직의 프로필";
  else if (!org && active[0]) label = `자동 · ${active[0].label}`;
  else if (rows.length === 1 && active[0]) label = active[0].label;
  return { active, label, current };
}

export function LinkProfiles({ org, onSelected }: { org?: string; onSelected?: () => void }) {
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
            setError(errorMessage(e, "Chrome 프로필을 불러오지 못했어요."));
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
      (e) => errorMessage(e, "기본 프로필을 저장하지 못했어요."),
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
      (e) => errorMessage(e, "Chrome 연결을 해제하지 못했어요."),
    );
  };

  const picker = (id: string) => {
    if (!data) return null;
    const { active, label, current } = selection(data, id);
    if (onSelected && !active.length) return null;
    const ariaTitle = id ? orgName(id) : "조직이 없는 링크";
    const title = id ? orgName(id) : "조직이 없는 대화의 기본 프로필";
    const hasSelection = !onSelected && current && !current.paused;
    const selected = hasSelection ? key(current) : "";
    const placeholder = onSelected ? "프로필 선택" : label;
    return (
      <span className="settings-row" key={id}>
        {!onSelected && <span className="settings-label">{title}</span>}
        <Select
          label={`${ariaTitle} Chrome 프로필`}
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
          Chrome 연결
        </Button>
        <ErrorLine>{error}</ErrorLine>
      </span>
    );
  }

  const orgMap = new Map((directory?.organizations ?? []).map((o) => [o.id, o.name]));
  const profileOrgs = data?.profiles.map((p) => p.org) ?? [];
  const orgIds = [...new Set([...orgMap.keys(), ...profileOrgs])];

  return (
    <section className="settings-section">
      <div className="settings-head-group">
        <h3>조직별 Chrome 프로필</h3>
        <p className="settings-hint">
          조직마다 여러 Chrome 프로필을 연결하고 기본 링크 프로필을 고를 수 있어요.
        </p>
      </div>
      <div className="flex flex-col gap-3">
        {orgIds.map((id) => {
          const items = (data?.profiles ?? []).filter((p) => p.org === id);
          const defaultId = data?.organizations[id];
          return (
            <div
              className="flex flex-col gap-2.5 rounded-xl border border-border/60 bg-card p-3.5"
              key={id}
            >
              <div className="flex items-center justify-between gap-2.5">
                <strong>{orgMap.get(id) ?? orgName(id)}</strong>
                <Button variant="outline" size="xs" onClick={() => open("chrome", id)}>
                  <Plus size={13} />
                  프로필 추가
                </Button>
              </div>
              {items.length ? (
                <div className="flex flex-col gap-1.5">
                  {items.map((item) => {
                    const isDefault =
                      defaultId === item.profileId || (!defaultId && items.length === 1);
                    const name = item.profileName || item.label;
                    const meta = [item.account, item.paused ? "일시정지" : ""]
                      .filter(Boolean)
                      .join(" · ");
                    return (
                      <div
                        className="flex items-center justify-between gap-2.5 rounded-lg bg-muted/45 px-2.5 py-2"
                        key={`${item.org}:${item.profileId}`}
                      >
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <strong className="text-[13px] font-semibold">{name}</strong>
                          {meta && <small className="text-xs text-muted-foreground">{meta}</small>}
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            type="button"
                            size="xs"
                            variant={isDefault ? "secondary" : "outline"}
                            disabled={busy || item.paused || isDefault}
                            onClick={() => change(id, item)}
                          >
                            <Star size={12} />
                            {isDefault ? "기본 링크용" : "기본으로 지정"}
                          </Button>
                          <Button
                            type="button"
                            size="icon-sm"
                            variant="ghost"
                            disabled={busy}
                            aria-label={`${name} 연결 해제`}
                            title={`${name} 연결 해제`}
                            onClick={() => revoke(item)}
                          >
                            <Unlink />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <p className="settings-hint">연결된 Chrome 프로필이 없어요.</p>
              )}
            </div>
          );
        })}
      </div>
      {picker("")}
      <ErrorLine>{error}</ErrorLine>
    </section>
  );
}
