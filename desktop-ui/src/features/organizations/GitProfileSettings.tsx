import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import type { Project } from "@/lib/workspace";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { GitHubLogin } from "./GitHubLogin";
import {
  type GitProfile,
  addAuthor,
  bindGitProfile,
  isGitService,
  removeGitProfile,
  routeGitProfile,
  unbindGitProfile,
  updateGitProfile,
} from "./git-policy";
import type { Directory } from "./policy";
import { updateDirectory, useDirectory } from "./store";

type Save = (change: (dir: Directory) => Directory) => Promise<void>;
type Scope = { directory: Directory; org: string; busy: boolean; save: Save };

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
        if (live) setError(errorMessage(cause, "프로젝트를 불러오지 못했어요."));
      },
    );
    return () => {
      live = false;
    };
  }, []);
  const paths = new Map(
    projects.filter((p) => p.org === org && !p.assistant && p.path).map((p) => [p.path, p.name]),
  );
  const bindings = directory.git?.bindings.filter((b) => b.org === org) ?? [];
  for (const b of bindings)
    if (b.repository && !paths.has(b.repository)) paths.set(b.repository, b.repository);
  return { paths, error, bindings };
}
function RepositoryBindings({ directory, org, busy, save }: Scope) {
  const { paths, error, bindings } = useRepositories(directory, org);
  const profiles = directory.git?.profiles.filter((p) => p.org === org) ?? [];
  if (error) return <ErrorLine>{error}</ErrorLine>;
  if (!paths.size)
    return (
      <p className="text-muted-foreground">
        프로젝트를 연결하면 저장소별로 다른 프로필을 지정할 수 있어요.
      </p>
    );
  const options = [
    { value: "", label: "조직 기본값" },
    ...profiles.map((p) => ({ value: p.id, label: `${p.name} · ${p.email}` })),
  ];
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-[13px] font-semibold">저장소별 예외</h4>
      {Array.from(paths, ([path, name]) => (
        <div className="flex flex-wrap items-center justify-between gap-2" key={path}>
          <span className="min-w-0 truncate text-[13px]" title={path}>
            {name}
          </span>
          <Select
            label={`${name} Git 프로필`}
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

function AuthorEditor({
  org,
  directory,
  busy,
  save,
  editing,
  close,
  ko,
  quick,
}: Scope & { editing: GitProfile | null; close: () => void; ko: boolean; quick: boolean }) {
  const [name, setName] = useState(editing?.name ?? "");
  const [email, setEmail] = useState(editing?.email ?? "");
  const cli = editing?.cliLogin;
  const cliValue = cli ? `cli:${cli}` : "";
  const [account, setAccount] = useState(editing?.account ?? cliValue);
  const accounts = directory.accounts.filter(
    (a) => !a.archived && !a.needsReconnect && a.scope.includes(org) && isGitService(a.service),
  );
  const saveLabel = ko ? "저장" : "Save";
  const editLabel = ko ? "변경 저장" : "Save changes";
  const isDisabled = busy || !name.trim() || !email.trim();
  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (isDisabled) return;
        const profile = {
          org,
          name,
          email,
          id: editing?.id ?? crypto.randomUUID(),
          account: account === cliValue ? undefined : account || undefined,
          cliLogin: account === cliValue ? cli : undefined,
        };
        void save((s) => (editing ? updateGitProfile(s, profile) : addAuthor(s, profile)));
      }}
    >
      <div className="grid grid-cols-2 gap-2">
        <label className="grid min-w-0 gap-1">
          {ko ? "작성자 이름" : "Author name"}
          <Input required value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="grid min-w-0 gap-1">
          {ko ? "이메일" : "Email"}
          <Input required type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
      </div>
      {!quick && (
        <Select
          label="HTTPS 계정"
          disabled={busy}
          value={account}
          onValueChange={setAccount}
          options={[
            { value: "", label: "계정 연결 안 함" },
            ...(cli ? [{ value: cliValue, label: `@${cli} (gh)` }] : []),
            ...accounts.map((a) => ({ value: a.id, label: `${a.label} · ${a.service}` })),
          ]}
        />
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" disabled={busy} onClick={close}>
          {ko ? "취소" : "Cancel"}
        </Button>
        <Button type="submit" disabled={isDisabled}>
          {editing ? editLabel : saveLabel}
        </Button>
      </div>
    </form>
  );
}

export type GitStatus = { ready: boolean; busy: boolean };
type Props = { initialOrg?: string; ko?: boolean; onStatus?: (status: GitStatus) => void };
export function GitProfileSettings({ ko = true, initialOrg = "", onStatus }: Props) {
  const { directory, error } = useDirectory();
  const [selection, setSelection] = useState(initialOrg);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<GitProfile | null>();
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
  if (!directory) return <output>{ko ? "조직 불러오는 중…" : "Loading organizations…"}</output>;
  const defaultId = routeGitProfile(directory, org, null)?.id;
  const close = () => {
    setEditing(undefined);
    setDeleting("");
    setFailure("");
  };
  const save: Save = async (change) => {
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
            ko ? "Git 프로필과 계정을 확인해 주세요." : "Check the Git author and account.",
          ),
        ),
      () => setBusy(false),
    );
  };
  const scope = { org, directory, busy, save };
  const body = (
    <>
      <div className={quick ? "flex flex-wrap items-center gap-2" : "settings-row"}>
        <span className={quick ? undefined : "settings-label"}>{ko ? "조직" : "Organization"}</span>
        <Select
          label={ko ? "조직 선택" : "Choose organization"}
          value={org}
          required
          disabled={busy}
          onValueChange={(id) => {
            close();
            setSelection(id);
          }}
          options={orgs.map((o) => ({ value: o.id, label: o.name }))}
        />
      </div>
      {org && (
        <>
          {editing === undefined && (
            <div className={quick ? "flex flex-wrap items-start gap-2" : "settings-row"}>
              {!quick && (
                <span className="settings-label">
                  GitHub 연결 및 작성자
                  <small>조직에 연결된 GitHub 계정으로 커밋·PR·저장소 인증을 수행합니다.</small>
                </span>
              )}
              <div className="flex flex-wrap items-start gap-2">
                <GitHubLogin key={org} org={org} ko={ko} busy={busy} onBusy={setBusy} />
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    close();
                    setEditing(null);
                  }}
                >
                  {ko ? "작성자 추가" : "Add author"}
                </Button>
              </div>
            </div>
          )}
          {editing !== undefined && (
            <div className={quick ? undefined : "border-t border-border px-4 py-3.5"}>
              <AuthorEditor
                key={editing?.id ?? "new"}
                {...scope}
                editing={editing}
                close={close}
                ko={ko}
                quick={quick}
              />
            </div>
          )}
          {failure && (
            <div className={quick ? undefined : "border-t border-border px-4 py-2"}>
              <ErrorLine>{failure}</ErrorLine>
            </div>
          )}
          {profiles.map((p) => (
            <div
              key={p.id}
              className={
                quick
                  ? "flex flex-wrap items-center justify-between gap-2 border-b pb-2"
                  : "settings-row"
              }
            >
              <div className={quick ? "grid min-w-0 gap-1" : "settings-label"}>
                <span className="inline-flex flex-wrap items-center gap-1.5 font-medium">
                  <strong className="truncate font-semibold">{p.name}</strong>
                  {p.id === defaultId && (
                    <span
                      className={quick ? "text-xs text-muted-foreground" : "settings-pill is-ok"}
                    >
                      {ko ? "조직 기본" : "Default"}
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
                  {p.id !== defaultId && (
                    <Button
                      variant="outline"
                      size="sm"
                      aria-label={`${p.name} 기본 지정`}
                      disabled={busy}
                      onClick={() => void save((s) => bindGitProfile(s, org, null, p.id))}
                    >
                      기본 지정
                    </Button>
                  )}
                  {p.id === defaultId && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => void save((s) => unbindGitProfile(s, org, null))}
                    >
                      기본 해제
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`${p.name} 편집`}
                    disabled={busy}
                    onClick={() => {
                      close();
                      setEditing(p);
                    }}
                  >
                    편집
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    aria-label={`${p.name} 삭제`}
                    disabled={busy}
                    onClick={() => {
                      close();
                      setDeleting(p.id);
                    }}
                  >
                    삭제
                  </Button>
                </div>
              )}
              {deleting === p.id && (
                <div className="flex w-full flex-wrap items-center gap-2 pt-2 text-[13px]">
                  작성자와 저장소 지정을 삭제할까요?
                  <Button size="sm" disabled={busy} variant="outline" onClick={close}>
                    취소
                  </Button>
                  <Button
                    size="sm"
                    disabled={busy}
                    variant="destructive"
                    onClick={() => void save((s) => removeGitProfile(s, org, p.id))}
                  >
                    삭제 확인
                  </Button>
                </div>
              )}
            </div>
          ))}
          {!quick && ready && (
            <div className="border-t border-border px-4 py-3.5">
              <RepositoryBindings {...scope} />
            </div>
          )}
        </>
      )}
    </>
  );
  if (quick) {
    return (
      <section className="git-profile-settings grid min-w-0 gap-3 text-[13px]">{body}</section>
    );
  }
  return (
    <section className="settings-section git-profile-settings">
      <div className="settings-group-head">
        <div className="settings-head-group">
          <h3>Git 프로필</h3>
          <p className="settings-hint">
            조직별로 커밋·PR·저장소 인증에 쓸 Git 작성자와 GitHub 계정을 연결합니다.
          </p>
        </div>
      </div>
      <div className="settings-card">{body}</div>
    </section>
  );
}
