import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { Select } from "@/components/ui/select";
import { attempt } from "@/lib/attempt";
import { displayLanguage, errorMessage, watchDisplayLanguage } from "@/lib/error-text";
import { type Text, textFor } from "@/lib/translation";
import type { Project } from "@/lib/workspace";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, useSyncExternalStore } from "react";
import { GitHubLogin } from "./GitHubLogin";
import { AuthorEditor, GitOrgSummaryRows, type GitSave, type GitScope } from "./GitOrgSummaryRows";
import {
  type GitProfile,
  bindGitProfile,
  removeGitProfile,
  routeGitProfile,
  unbindGitProfile,
} from "./git-policy";
import type { Directory } from "./policy";
import { updateDirectory, useDirectory } from "./store";

export function useRepositories(directory: Directory, org: string) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    void attempt(
      async () => {
        const result = await invoke<Project[]>("workspace_query", {
          request: { kind: "projects" },
        });
        if (live) setProjects(Array.isArray(result) ? result : []);
      },
      (cause) => {
        if (live)
          setError(
            errorMessage(cause, {
              en: "Could not load projects.",
              ko: "프로젝트를 불러오지 못했어요.",
            }),
          );
      },
    );
    return () => {
      live = false;
    };
  }, []);
  const paths = new Map(
    projects.flatMap((p) => (p.org === org && !p.assistant && p.path ? [[p.path, p.name]] : [])),
  );
  const bindings = directory.git?.bindings.filter((b) => b.org === org) ?? [];
  for (const b of bindings)
    if (b.repository && !paths.has(b.repository)) paths.set(b.repository, b.repository);
  return { paths, error, bindings };
}

function RepositoryBindings({ directory, org, busy, save, t }: GitScope & { t: Text }) {
  const { paths, error, bindings } = useRepositories(directory, org);
  const profiles = directory.git?.profiles.filter((p) => p.org === org) ?? [];
  if (error) return <ErrorLine>{error}</ErrorLine>;
  if (!paths.size)
    return (
      <p className="text-muted-foreground">
        {t(
          "Link a project to choose a different profile for each repository.",
          "프로젝트를 연결하면 저장소별로 다른 프로필을 지정할 수 있어요.",
        )}
      </p>
    );
  const options = [
    { value: "", label: t("Organization default", "조직 기본값") },
    ...profiles.map((p) => ({ value: p.id, label: `${p.name} · ${p.email}` })),
  ];
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-[13px] font-semibold">{t("Repository overrides", "저장소별 예외")}</h4>
      {Array.from(paths, ([path, name]) => (
        <div className="flex flex-wrap items-center justify-between gap-2" key={path}>
          <span className="min-w-0 truncate text-[13px]" title={path}>
            {name}
          </span>
          <Select
            label={t("{name} Git profile", "{name} Git 프로필", { name })}
            options={options}
            disabled={busy}
            value={bindings.find((b) => b.repository === path)?.profile ?? ""}
            onValueChange={(id) =>
              void save((s) =>
                id ? bindGitProfile(s, org, path, id) : unbindGitProfile(s, org, path),
              )
            }
          />
        </div>
      ))}
    </div>
  );
}

export type GitDraft = { open: boolean; org: string; name: string; email: string };
export type GitStatus = { ready: boolean; busy: boolean };
type Props = {
  initialOrg?: string;
  language?: "ko" | "en";
  draft?: GitDraft;
  onDraftChange?: (draft: GitDraft) => void;
  onStatus?: (status: GitStatus) => void;
};
export function GitProfileSettings({
  language: selected,
  initialOrg = "",
  draft,
  onDraftChange,
  onStatus,
}: Props) {
  const shown = useSyncExternalStore(watchDisplayLanguage, displayLanguage, displayLanguage);
  const language = selected ?? shown;
  const t = textFor(language);
  const { directory, error } = useDirectory();
  const [selection, setSelection] = useState(draft?.org || initialOrg);
  const [expandedOrg, setExpandedOrg] = useState("");
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<GitProfile | null | undefined>(() =>
    draft?.open ? null : undefined,
  );
  const [deleting, setDeleting] = useState("");
  const [failure, setFailure] = useState("");
  const orgs = directory?.organizations ?? [];
  const single = orgs.length === 1 ? orgs[0]?.id : "";
  const chosen = orgs.some((o) => o.id === selection) ? selection : "";
  const org = chosen || directory?.current || single || "";
  const profiles = directory?.git?.profiles.filter((p) => p.org === org) ?? [];
  const ready = profiles.length > 0;
  const quick = !!onStatus;
  useEffect(() => {
    onStatus?.({ ready, busy });
  }, [ready, busy, onStatus]);
  if (error) return <ErrorLine>{error}</ErrorLine>;
  if (!directory) return <output>{t("Loading organizations…", "조직 불러오는 중…")}</output>;
  const close = () => {
    setEditing(undefined);
    setDeleting("");
    setFailure("");
    onDraftChange?.({ open: false, org, name: "", email: "" });
  };
  const save: GitSave = async (change) => {
    setBusy(true);
    setFailure("");
    await attempt(
      async () => {
        await updateDirectory(change);
        close();
      },
      (cause) =>
        setFailure(
          errorMessage(
            cause,
            t("Check the Git author and account.", "Git 프로필과 계정을 확인해 주세요."),
          ),
        ),
      () => setBusy(false),
    );
  };
  const renderOrgPanel = (targetOrg: string) => {
    const targetProfiles = directory.git?.profiles.filter((p) => p.org === targetOrg) ?? [];
    const targetDefault = routeGitProfile(directory, targetOrg, null)?.id;
    const targetReady = targetProfiles.length > 0;
    const targetScope = { org: targetOrg, directory, busy, save };
    return (
      <>
        {editing === undefined && (
          <div className={quick ? "flex flex-wrap items-start gap-2" : "settings-row"}>
            {!quick && (
              <span className="settings-label">
                {t("GitHub connection and authors", "GitHub 연결 및 작성자")}
                <small>
                  {t(
                    "Commits, pull requests and repository sign-in use the {service} account linked to the organization.",
                    "조직에 연결된 {service} 계정으로 커밋·PR·저장소 인증을 수행합니다.",
                    { service: "GitHub" },
                  )}
                </small>
              </span>
            )}
            <div className="flex flex-wrap items-start gap-2">
              <GitHubLogin
                key={targetOrg}
                org={targetOrg}
                language={language}
                busy={busy}
                onBusy={setBusy}
              />
              <Button
                variant="outline"
                size={quick ? "default" : "sm"}
                disabled={busy}
                onClick={() => {
                  close();
                  setEditing(null);
                  onDraftChange?.({ open: true, org: targetOrg, name: "", email: "" });
                }}
              >
                {t("Add author", "작성자 추가")}
              </Button>
            </div>
          </div>
        )}
        {editing !== undefined && (
          <div className={quick ? undefined : "border-t border-border px-4 py-3.5"}>
            <AuthorEditor
              key={editing?.id ?? "new"}
              {...targetScope}
              editing={editing}
              close={close}
              language={language}
              quick={quick}
              initialName={draft?.name}
              initialEmail={draft?.email}
              onDraftFields={
                editing === null && onDraftChange
                  ? (fields) => onDraftChange({ open: true, org: targetOrg, ...fields })
                  : undefined
              }
            />
          </div>
        )}
        {failure && (
          <div className={quick ? undefined : "border-t border-border px-4 py-2"}>
            <ErrorLine>{failure}</ErrorLine>
          </div>
        )}
        {targetProfiles.map((p) => (
          <div
            key={p.id}
            className={
              quick
                ? "flex flex-wrap items-center justify-between gap-2 border-b pb-2"
                : "settings-row border-t border-border"
            }
          >
            <div className={quick ? "grid min-w-0 gap-1" : "settings-label"}>
              <span className="inline-flex flex-wrap items-center gap-1.5 font-medium">
                <strong className="truncate font-semibold">{p.name}</strong>
                {p.id === targetDefault && (
                  <span className={quick ? "text-xs text-muted-foreground" : "settings-pill is-ok"}>
                    {t("Default", "조직 기본")}
                  </span>
                )}
              </span>
              <small className="truncate text-muted-foreground">
                {[
                  p.email,
                  p.cliLogin ? `@${p.cliLogin}` : "",
                  p.account
                    ? (directory.accounts.find((a) => a.id === p.account)?.label ?? "")
                    : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </small>
            </div>
            {!quick && (
              <div className="flex flex-wrap gap-1">
                {p.id !== targetDefault && (
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={t("Set {name} as default", "{name} 기본 지정", { name: p.name })}
                    disabled={busy}
                    onClick={() => void save((s) => bindGitProfile(s, targetOrg, null, p.id))}
                  >
                    {t("Set as default", "기본 지정")}
                  </Button>
                )}
                {p.id === targetDefault && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => void save((s) => unbindGitProfile(s, targetOrg, null))}
                  >
                    {t("Remove default", "기본 해제")}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t("Edit {name}", "{name} 편집", { name: p.name })}
                  disabled={busy}
                  onClick={() => {
                    close();
                    setEditing(p);
                  }}
                >
                  {t("Edit", "편집")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t("Delete {name}", "{name} 삭제", { name: p.name })}
                  disabled={busy}
                  onClick={() => {
                    close();
                    setDeleting(p.id);
                  }}
                >
                  {t("Delete", "삭제")}
                </Button>
              </div>
            )}
            {deleting === p.id && (
              <div className="flex w-full flex-wrap items-center gap-2 pt-2 text-[13px]">
                {t(
                  "Delete this author and its repository assignments?",
                  "작성자와 저장소 지정을 삭제할까요?",
                )}
                <Button size="sm" disabled={busy} variant="outline" onClick={close}>
                  {t("Cancel", "취소")}
                </Button>
                <Button
                  size="sm"
                  disabled={busy}
                  variant="destructive"
                  onClick={() => void save((s) => removeGitProfile(s, targetOrg, p.id))}
                >
                  {t("Confirm delete", "삭제 확인")}
                </Button>
              </div>
            )}
          </div>
        ))}
        {!quick && targetReady && (
          <div className="border-t border-border px-4 py-3.5">
            <RepositoryBindings {...targetScope} t={t} />
          </div>
        )}
      </>
    );
  };
  if (quick) {
    return (
      <section className="git-profile-settings grid min-w-0 gap-3 text-[13px]">
        <div className="flex flex-wrap items-center gap-2">
          <span>{t("Organization", "조직")}</span>
          <Select
            label={t("Choose organization", "조직 선택")}
            value={org}
            required
            disabled={busy}
            onValueChange={(id) => {
              close();
              setSelection(id);
              onDraftChange?.({ open: false, org: id, name: "", email: "" });
            }}
            options={orgs.map((o) => ({ value: o.id, label: o.name }))}
          />
        </div>
        {org && renderOrgPanel(org)}
      </section>
    );
  }
  return (
    <section className="settings-section git-profile-settings">
      <div className="settings-group-head">
        <div className="settings-head-group">
          <h3>{t("GitHub work account", "GitHub 작업 계정")}</h3>
          <p className="settings-hint">
            {t(
              "Connect the {service} account each organization uses for commits, pull requests and repository sign-in.",
              "조직별로 커밋·PR·저장소 인증에 쓸 {service} 계정을 연결합니다.",
              { service: "GitHub" },
            )}
          </p>
        </div>
      </div>
      <div className="settings-card overflow-hidden">
        <GitOrgSummaryRows
          directory={directory}
          language={language}
          expandedOrg={expandedOrg}
          busy={busy}
          onOpenOrg={(nextOrg) => {
            close();
            setExpandedOrg(nextOrg);
            if (nextOrg) setSelection(nextOrg);
          }}
          onRequestUnlink={(orgId, profile) => {
            close();
            setExpandedOrg(orgId);
            setSelection(orgId);
            setDeleting(profile.id);
          }}
          renderPanel={renderOrgPanel}
        />
      </div>
    </section>
  );
}
