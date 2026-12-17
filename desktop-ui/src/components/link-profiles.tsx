import { ErrorLine } from "@/components/ui/error-line";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { orgName } from "@/lib/orgs";
import { publishOnSuccess, signals } from "@/lib/signals";
import { useAction } from "@/lib/use-action";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { Button } from "./ui/button";
import { Select } from "./ui/select";
import { notify } from "./ui/toast";
import { useWorkbench } from "./workbench";

type Choice = { org: string; profileId: string };
type Profiles = {
  profiles: (Choice & { paused: boolean; label: string })[];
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
  const [data, setData] = useState<Profiles>();
  const { busy, error, run: execute, setError } = useAction("");
  const revision = useRef(0);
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
  const picker = (id: string) => {
    if (!data) return null;
    const { active, label, current } = selection(data, id);
    if (onSelected && !active.length) return null;
    const title = id ? orgName(id) : "조직이 없는 링크";
    const hasSelection = !onSelected && current && !current.paused;
    const selected = hasSelection ? key(current) : "";
    const placeholder = onSelected ? "프로필 선택" : label;
    return (
      <span className="settings-row" key={id}>
        {!onSelected && <span className="settings-label">{title}</span>}
        <Select
          label={`${title} Chrome 프로필`}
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
  const orgs = new Set(data?.profiles.map((p) => p.org));
  const connect = (
    <Button variant="outline" onClick={() => open("chrome", org || undefined)}>
      Chrome 연결
    </Button>
  );
  if (onSelected)
    return (
      <span>
        {picker(org || "")}
        {connect}
        <ErrorLine>{error}</ErrorLine>
      </span>
    );
  return (
    <section className="settings-section">
      <h3>링크를 열 Chrome 프로필</h3>
      {picker("")}
      {[...orgs].map(picker)}
      {connect}
      <ErrorLine>{error}</ErrorLine>
    </section>
  );
}
