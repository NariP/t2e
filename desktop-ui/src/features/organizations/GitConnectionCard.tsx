import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { Select } from "@/components/ui/select";
import { attempt } from "@/lib/attempt";
import type { Approval } from "@/lib/workspace";
import { useState } from "react";
import { GitHubLogin } from "./GitHubLogin";
import { useRepositories } from "./GitProfileSettings";
import { bindGitProfile, gitLogin, routeGitProfile, unbindGitProfile } from "./git-policy";
import type { Directory } from "./policy";
import { updateDirectory, useDirectory } from "./store";

type Props = {
  approval: Approval;
  onAnswer: (allow: boolean, answers: Record<string, string>) => Promise<void>;
};

export function GitConnectionCard({ approval, onAnswer }: Props) {
  const { directory, error } = useDirectory();
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const org = approval.org || selected;
  const visible = directory?.organizations.find((o) => o.id === org);
  return (
    <article className="tool-card grid min-w-0 gap-2 [&_.select-trigger>span]:min-w-0 [&_.select-value]:whitespace-normal [&_.select-value]:text-left">
      <h3>{approval.title}</h3>
      {error && <ErrorLine>조직 정보를 읽지 못했어요.</ErrorLine>}
      {directory && !approval.org && (
        <Select
          label="조직 선택"
          value={selected}
          options={[
            { value: "", label: "조직 선택" },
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
          취소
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
  const disconnect = path ? "저장소 지정 해제" : "연결 해제";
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
      () => setFailure("연결 상태를 확인하고 다시 시도해 주세요."),
      () => setBusy(false),
    );
  }
  return (
    <>
      <strong>{directory.organizations.find((o) => o.id === org)?.name}</strong>
      <ErrorLine>{error}</ErrorLine>
      {paths.size > 0 && (
        <Select
          label="적용 대상"
          value={path}
          disabled={busy}
          options={[
            { value: "", label: "조직 기본값" },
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
          연결됨 · @{login}
          {!assigned && " (조직 기본값)"}
        </output>
      )}
      {shouldListAccounts && !confirm && (
        <>
          <p>계정을 선택하면 이 대상에 연결합니다. 터미널의 활성 계정은 바뀌지 않아요.</p>
          {profiles.map((p) => (
            <Button
              key={p.id}
              disabled={busy}
              variant="outline"
              onClick={() => void save((s) => bindGitProfile(s, org, repository, p.id))}
            >
              @{gitLogin(directory, p)} 연결 (금고)
            </Button>
          ))}
          <GitHubLogin
            key={path}
            org={org}
            ko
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
            다른 계정으로 바꾸기
          </Button>
          <Button disabled={busy} onClick={() => void finish()}>
            이 계정으로 계속
          </Button>
        </div>
      )}
      {confirm && (
        <div className="inline-card-actions">
          <Button
            disabled={busy}
            onClick={() => void save((s) => unbindGitProfile(s, org, repository))}
          >
            {disconnect} 승인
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
            취소
          </Button>
        </div>
      )}
    </>
  );
}
