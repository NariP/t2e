import { Button } from "@/components/ui/button";
import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { tagLabel } from "@/lib/orgs";
import { Archive, Check, RefreshCw, RotateCcw } from "lucide-react";

export type Account = {
  id: string;
  org: string;
  service: string;
  label: string;
  identity: string;
  scope: string;
  kind: string;
  hasSecret: boolean;
  archived: boolean;
};
export type ResourceResult = {
  rows: { id: string; name: string; status: string | null }[];
  note: string;
  checkedAt: string;
};

function accountStatus(t: Text, account: Account, result?: ResourceResult, error?: string) {
  if (account.archived) return t("Archived", "보관됨");
  if (result) return t("Lookup worked", "조회 확인");
  if (error) return t("Check the connection", "연결 확인 필요");
  return account.hasSecret
    ? t("Key saved · Linked separately", "키 저장됨 · 연동 별도")
    : t("Account added", "계정 등록됨");
}
export function VaultAccountCard({
  account,
  result,
  error,
  busy,
  canQuery,
  onEdit,
  onQuery,
  onArchive,
}: {
  account: Account;
  result?: ResourceResult;
  error?: string;
  busy: boolean;
  canQuery: boolean;
  onEdit: () => void;
  onQuery: () => void;
  onArchive: () => void;
}) {
  const t = useText();
  return (
    <article>
      <div className="vault-account-top">
        <div>
          <h3>{account.label}</h3>
          <p>
            {tagLabel(account.org)} ·{" "}
            {account.identity || t("No account details", "계정 정보 미입력")}
          </p>
        </div>
        <span className="vault-status">{accountStatus(t, account, result, error)}</span>
      </div>
      {account.scope && (
        <p className="vault-scope">
          {account.scope.startsWith("env:")
            ? t("Imported from an env file", "환경 파일에서 가져옴")
            : t("Scope: {scope}", "범위: {scope}", { scope: account.scope })}
        </p>
      )}
      <div className="vault-actions">
        {!account.archived && (
          <Button size="sm" variant="outline" disabled={busy} onClick={onEdit}>
            {t("Edit account", "계정 수정")}
          </Button>
        )}
        {!account.archived && canQuery && (
          <Button size="sm" variant="outline" disabled={busy} onClick={onQuery}>
            <RefreshCw size={14} />
            {t("Look up with this account", "계정으로 조회")}
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={onArchive}>
          {account.archived ? <RotateCcw size={14} /> : <Archive size={14} />}
          {account.archived ? t("Restore", "복원") : t("Archive", "보관")}
        </Button>
      </div>
      <ErrorLine>{error}</ErrorLine>
      {result && (
        <div className="connector-results">
          <p>
            <Check size={14} />
            {result.note}
          </p>
          {result.rows.length ? (
            <ul>
              {result.rows.map((row) => (
                <li key={row.id}>
                  <strong>{row.name || row.id}</strong>
                  <span>{row.status || row.id}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p>
              {t(
                "Nothing found. Check the account's permissions and scope.",
                "조회된 항목이 없습니다. 계정 권한과 범위를 확인하세요.",
              )}
            </p>
          )}
        </div>
      )}
    </article>
  );
}
