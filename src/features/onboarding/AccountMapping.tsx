import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
import type { LegacyAccount, OrgProposal, Scope } from "./mapping";

export function AccountMapping({
  accounts,
  organizations,
  selected,
  change,
  ko,
}: {
  accounts: LegacyAccount[];
  organizations: OrgProposal[];
  selected: (a: LegacyAccount) => Scope;
  change: (id: string, next: Scope) => void;
  ko: boolean;
}) {
  if (!accounts.length) return null;
  return (
    <>
      <p>
        {ko
          ? "계정 이름과 사용 범위를 등록한 뒤 인증을 다시 연결해 주세요."
          : "Register account names and scopes, then reconnect each credential."}
      </p>
      {accounts.map((account) => {
        const current = selected(account);
        return (
          <fieldset key={account.id}>
            <legend>
              {account.label} · {account.service}
            </legend>
            <Label>
              {ko ? "소속 조직" : "Owner"}
              <Select
                value={current.owner}
                onChange={(e) => change(account.id, { ...current, owner: e.target.value })}
              >
                <option value="">{ko ? "조직 선택" : "Choose an organization"}</option>
                {organizations.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name}
                  </option>
                ))}
              </Select>
            </Label>
            {organizations.map((org) => (
              <Label key={org.id}>
                <Input
                  type="checkbox"
                  checked={current.scope.includes(org.id)}
                  onChange={(e) =>
                    change(account.id, {
                      ...current,
                      scope: e.target.checked
                        ? [...current.scope, org.id]
                        : current.scope.filter((id) => id !== org.id),
                    })
                  }
                />
                {org.name}
              </Label>
            ))}
          </fieldset>
        );
      })}
    </>
  );
}
