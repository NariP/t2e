import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { Select } from "@/components/ui/select";
import { attempt } from "@/lib/attempt";
import { displayLanguage, watchDisplayLanguage } from "@/lib/error-text";
import type { Approval } from "@/lib/workspace";
import { useState, useSyncExternalStore } from "react";
import { GitHubLogin } from "./GitHubLogin";
import { useRepositories } from "./GitProfileSettings";
import { bindGitProfile, gitLogin, routeGitProfile, unbindGitProfile } from "./git-policy";
import { useText } from "./language";
import type { Directory } from "./policy";
import { updateDirectory, useDirectory } from "./store";

type Props = {
  approval: Approval;
  onAnswer: (allow: boolean, answers: Record<string, string>) => Promise<void>;
};

export function GitConnectionCard({ approval, onAnswer }: Props) {
  const t = useText();
  const { directory, error } = useDirectory();
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const org = approval.org || selected;
  const visible = directory?.organizations.find((o) => o.id === org);
  return (
    <article className="tool-card grid min-w-0 gap-2 [&_.select-trigger>span]:min-w-0 [&_.select-value]:whitespace-normal [&_.select-value]:text-left">
      <h3>{approval.title}</h3>
      {error && (
        <ErrorLine>
          {t("Could not read organization details.", "조직 정보를 읽지 못했어요.")}
        </ErrorLine>
      )}
      {directory && !approval.org && (
        <Select
          label={t("Choose organization", "조직 선택")}
          value={selected}
          options={[
            { value: "", label: t("Choose organization", "조직 선택") },
            ...directory.organizations.map((o) => ({ value: o.id, label: o.name })),
          ]}
          disabled={busy}
          onValueChange={setSelected}
        />
      )}
      {directory && visible && (
        <Connection
          key={org}
          projectPath={approval.repository}
          directory={directory}
          org={org}
          onAnswer={onAnswer}
          busy={busy}
          setBusy={setBusy}
        />
      )}
      {!visible && (
        <Button variant="ghost" onClick={() => void onAnswer(false, {})}>
          {t("Cancel", "취소")}
        </Button>
      )}
    </article>
  );
}

type ConnectionProps = Pick<Props, "onAnswer"> & {
  projectPath?: string;
  directory: Directory;
  org: string;
  busy: boolean;
  setBusy: (busy: boolean) => void;
};
function Connection({ directory, projectPath, org, busy, setBusy, onAnswer }: ConnectionProps) {
  const t = useText();
  const language = useSyncExternalStore(watchDisplayLanguage, displayLanguage, displayLanguage);
  const { paths, error, bindings } = useRepositories(directory, org);
  const [path, setPath] = useState(
    () => bindings.find((b) => b.repository === projectPath)?.repository ?? "",
  );
  const [switching, setSwitching] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [failure, setFailure] = useState("");
  const repository = path || null;
  const login = gitLogin(directory, routeGitProfile(directory, org, repository));
  const assigned = bindings.some((b) => b.repository === repository);
  const shouldListAccounts = !login || switching || !assigned;
  const hasCurrentAccount = login && assigned && !switching && !confirm;
  const profiles =
    directory.git?.profiles.filter((p) => p.org === org && p.account && gitLogin(directory, p)) ??
    [];
  const disconnect = path
    ? t("Unassign repository", "저장소 지정 해제")
    : t("Disconnect", "연결 해제");
  const approveDisconnect = path
    ? t("Approve unassigning repository", "저장소 지정 해제 승인")
    : t("Approve disconnect", "연결 해제 승인");
  async function finish() {
    setSwitching(false);
    setConfirm(false);
    await onAnswer(true, path ? { org, repository: path } : { org });
  }
  async function save(change: (s: Directory) => Directory) {
    setBusy(true);
    setFailure("");
    await attempt(
      async () => {
        await updateDirectory(change);
        await finish();
      },
      () =>
        setFailure(
          t("Check the connection and try again.", "연결 상태를 확인하고 다시 시도해 주세요."),
        ),
      () => setBusy(false),
    );
  }
  return (
    <>
      <strong>{directory.organizations.find((o) => o.id === org)?.name}</strong>
      <ErrorLine>{error}</ErrorLine>
      {paths.size > 0 && (
        <Select
          label={t("Applies to", "적용 대상")}
          value={path}
          disabled={busy}
          options={[
            { value: "", label: t("Organization default", "조직 기본값") },
            ...Array.from(paths, ([value, label]) => ({ value, label })),
          ]}
          onValueChange={(value) => {
            setPath(value);
            setSwitching(false);
            setConfirm(false);
          }}
        />
      )}
      {login && (
        <output>
          {assigned
            ? t("Connected · @{login}", "연결됨 · @{login}", { login })
            : t("Connected · @{login} (organization default)", "연결됨 · @{login} (조직 기본값)", {
                login,
              })}
        </output>
      )}
      {shouldListAccounts && !confirm && (
        <>
          <p>
            {t(
              "Choose an account to connect it here. The terminal's active account does not change.",
              "계정을 선택하면 이 대상에 연결합니다. 터미널의 활성 계정은 바뀌지 않아요.",
            )}
          </p>
          {profiles.map((p) => (
            <Button
              key={p.id}
              disabled={busy}
              variant="outline"
              onClick={() => void save((s) => bindGitProfile(s, org, repository, p.id))}
            >
              {t("Connect @{login} (Vault)", "@{login} 연결 (금고)", {
                login: gitLogin(directory, p) ?? "",
              })}
            </Button>
          ))}
          <GitHubLogin
            key={path}
            org={org}
            language={language}
            busy={busy}
            onBusy={setBusy}
            repository={repository}
            onConnected={finish}
          />
        </>
      )}
      {hasCurrentAccount && (
        <div className="inline-card-actions">
          <Button variant="outline" disabled={busy} onClick={() => setConfirm(true)}>
            {disconnect}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => setSwitching(true)}>
            {t("Switch to another account", "다른 계정으로 바꾸기")}
          </Button>
          <Button disabled={busy} onClick={() => void finish()}>
            {t("Continue with this account", "이 계정으로 계속")}
          </Button>
        </div>
      )}
      {confirm && (
        <div className="inline-card-actions">
          <Button
            disabled={busy}
            onClick={() => void save((s) => unbindGitProfile(s, org, repository))}
          >
            {approveDisconnect}
          </Button>
        </div>
      )}
      <ErrorLine>{failure}</ErrorLine>
      {!busy && (
        <div className="inline-card-actions">
          <Button
            variant="outline"
            onClick={() => {
              if (confirm || switching) {
                setConfirm(false);
                setSwitching(false);
                return;
              }
              void onAnswer(false, {});
            }}
          >
            {t("Cancel", "취소")}
          </Button>
        </div>
      )}
    </>
  );
}
