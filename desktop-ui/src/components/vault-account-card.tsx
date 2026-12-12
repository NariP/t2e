import { Button } from "@/components/ui/button";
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

function accountStatus(account: Account, result?: ResourceResult, error?: string) {
  if (account.archived) return "보관됨";
  if (result) return "조회 확인";
  if (error) return "연결 확인 필요";
  return account.hasSecret ? "키 저장됨 · 연동 별도" : "계정 등록됨";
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
  return (
    <article>
      <div className="vault-account-top">
        <div>
          <h3>{account.label}</h3>
          <p>
            {tagLabel(account.org)} · {account.identity || "계정 정보 미입력"}
          </p>
        </div>
        <span className="vault-status">{accountStatus(account, result, error)}</span>
      </div>
      {account.scope && (
        <p className="vault-scope">
          {account.scope.startsWith("env:") ? "환경 파일에서 가져옴" : `범위: ${account.scope}`}
        </p>
      )}
      <div className="vault-actions">
        {!account.archived && (
          <Button size="sm" variant="outline" disabled={busy} onClick={onEdit}>
            계정 수정
          </Button>
        )}
        {!account.archived && canQuery && (
          <Button size="sm" variant="outline" disabled={busy} onClick={onQuery}>
            <RefreshCw size={14} />
            계정으로 조회
          </Button>
        )}
        <Button size="sm" variant="ghost" disabled={busy} onClick={onArchive}>
          {account.archived ? <RotateCcw size={14} /> : <Archive size={14} />}
          {account.archived ? "복원" : "보관"}
        </Button>
      </div>
      {error && (
        <p role="alert" className="workspace-error">
          {error}
        </p>
      )}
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
            <p>조회된 항목이 없습니다. 계정 권한과 범위를 확인하세요.</p>
          )}
        </div>
      )}
    </article>
  );
}
