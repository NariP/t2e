import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { textFor } from "@/lib/translation";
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
  language,
  quick,
  initialName,
  initialEmail,
  onDraftFields,
}: GitScope & {
  editing: GitProfile | null;
  close: () => void;
  language: "en" | "ko";
  quick: boolean;
  initialName?: string;
  initialEmail?: string;
  onDraftFields?: (fields: { name: string; email: string }) => void;
}) {
  const t = textFor(language);
  const [name, setName] = useState(editing?.name ?? initialName ?? "");
  const [email, setEmail] = useState(editing?.email ?? initialEmail ?? "");
  const cli = editing?.cliLogin;
  const cliValue = cli ? `cli:${cli}` : "";
  const [account, setAccount] = useState(editing?.account ?? cliValue);
  const accounts = directory.accounts.filter(
    (a) => !a.archived && !a.needsReconnect && a.scope.includes(org) && isGitService(a.service),
  );
  const saveLabel = t("Save", "저장");
  const editLabel = t("Save changes", "변경 저장");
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
          {t("Author name", "작성자 이름")}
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
          {t("Email", "이메일")}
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
          label={t("HTTPS account", "HTTPS 계정")}
          disabled={busy}
          value={account}
          onValueChange={setAccount}
          options={[
            { value: "", label: t("Don't connect an account", "계정 연결 안 함") },
            ...(cli ? [{ value: cliValue, label: `@${cli} (gh)` }] : []),
            ...accounts.map((a) => ({ value: a.id, label: `${a.label} · ${a.service}` })),
          ]}
        />
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" disabled={busy} onClick={close}>
          {t("Cancel", "취소")}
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
  language,
  expandedOrg,
  busy,
  onOpenOrg,
  onRequestUnlink,
  renderPanel,
}: {
  directory: Directory;
  language: "en" | "ko";
  expandedOrg: string;
  busy: boolean;
  onOpenOrg: (orgId: string) => void;
  onRequestUnlink: (orgId: string, profile: GitProfile) => void;
  renderPanel: (orgId: string) => ReactNode;
}) {
  const t = textFor(language);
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
          ? [primary.email, accountLabel].filter(Boolean).join(" · ") ||
            t("Using repository permissions", "저장소 권한 사용 중")
          : t("Uses the default macOS Git settings.", "기본 macOS Git 설정을 사용합니다.");
        return (
          <div className="border-t border-border first:border-t-0" key={orgRow.id}>
            <div className="settings-row">
              <div className="settings-label">
                <span className="inline-flex flex-wrap items-center gap-1.5">
                  <span className="font-medium">
                    {primary
                      ? `${orgRow.name} · ${handle}`
                      : t("{name} · Not connected", "{name} · 연결 안 됨", { name: orgRow.name })}
                  </span>
                  {primary && (
                    <span className="settings-pill is-ok">{t("Connected", "연결됨")}</span>
                  )}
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
                    aria-label={t("Change account for {name}", "{name} 계정 변경", {
                      name: orgRow.name,
                    })}
                    title={t("Change account", "계정 변경")}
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
                    aria-label={t("Disconnect GitHub for {name}", "{name} GitHub 연결 해제", {
                      name: orgRow.name,
                    })}
                    title={t("Disconnect", "연결 해제")}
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
                  aria-label={t("Connect {name}", "{name} 연결", { name: orgRow.name })}
                  onClick={() => onOpenOrg(isExpanded ? "" : orgRow.id)}
                >
                  {isExpanded ? t("Close", "닫기") : t("Connect", "연결")}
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
