import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { Pencil, Unlink } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  type GitProfile,
  addAuthor,
  isGitService,
  routeGitProfile,
  updateGitProfile,
} from "./git-policy";
import type { Directory } from "./policy";

export type GitSave = (change: (dir: Directory) => Directory) => Promise<void>;
export type GitScope = { directory: Directory; org: string; busy: boolean; save: GitSave };

export function AuthorEditor({
  org,
  directory,
  busy,
  save,
  editing,
  close,
  ko,
  quick,
  initialName,
  initialEmail,
  onDraftFields,
}: GitScope & {
  editing: GitProfile | null;
  close: () => void;
  ko: boolean;
  quick: boolean;
  initialName?: string;
  initialEmail?: string;
  onDraftFields?: (fields: { name: string; email: string }) => void;
}) {
  const [name, setName] = useState(editing?.name ?? initialName ?? "");
  const [email, setEmail] = useState(editing?.email ?? initialEmail ?? "");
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
          <Input
            required
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              onDraftFields?.({ name: e.target.value, email });
            }}
          />
        </label>
        <label className="grid min-w-0 gap-1">
          {ko ? "이메일" : "Email"}
          <Input
            required
            type="email"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
              onDraftFields?.({ name, email: e.target.value });
            }}
          />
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

export function GitOrgSummaryRows({
  directory,
  expandedOrg,
  busy,
  onOpenOrg,
  onRequestUnlink,
  renderPanel,
}: {
  directory: Directory;
  expandedOrg: string;
  busy: boolean;
  onOpenOrg: (orgId: string) => void;
  onRequestUnlink: (orgId: string, profile: GitProfile) => void;
  renderPanel: (orgId: string) => ReactNode;
}) {
  return (
    <>
      {directory.organizations.map((orgRow) => {
        const orgProfiles = directory.git?.profiles.filter((p) => p.org === orgRow.id) ?? [];
        const primary = routeGitProfile(directory, orgRow.id, null) ?? orgProfiles[0];
        const isExpanded = expandedOrg === orgRow.id;
        const accountLabel = primary?.account
          ? (directory.accounts.find((a) => a.id === primary.account)?.label ?? "")
          : "";
        const handle = primary?.cliLogin ? `@${primary.cliLogin}` : primary?.name;
        const subText = primary
          ? [primary.email, accountLabel].filter(Boolean).join(" · ") || "저장소 권한 사용 중"
          : "기본 macOS Git 설정을 사용합니다.";
        return (
          <div className="border-t border-border first:border-t-0" key={orgRow.id}>
            <div className="settings-row">
              <div className="settings-label">
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  <span className="font-medium">
                    {primary ? `${orgRow.name} · ${handle}` : `${orgRow.name} · 연결 안 됨`}
                  </span>
                  {primary && <span className="settings-pill is-ok">연결됨</span>}
                </span>
                <small>{subText}</small>
              </div>
              {primary ? (
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    disabled={busy}
                    aria-label={`${orgRow.name} 계정 변경`}
                    title="계정 변경"
                    onClick={() => onOpenOrg(isExpanded ? "" : orgRow.id)}
                  >
                    <Pencil />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    className="settings-icon-danger"
                    disabled={busy}
                    aria-label={`${orgRow.name} GitHub 연결 해제`}
                    title="연결 해제"
                    onClick={() => onRequestUnlink(orgRow.id, primary)}
                  >
                    <Unlink />
                  </Button>
                </div>
              ) : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  aria-label={`${orgRow.name} 연결`}
                  onClick={() => onOpenOrg(isExpanded ? "" : orgRow.id)}
                >
                  {isExpanded ? "닫기" : "연결"}
                </Button>
              )}
            </div>
            {isExpanded && (
              <div className="border-t border-border bg-secondary/25">{renderPanel(orgRow.id)}</div>
            )}
          </div>
        );
      })}
    </>
  );
}
