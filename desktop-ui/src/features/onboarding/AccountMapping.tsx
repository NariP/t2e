import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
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
                label={ko ? "소속 조직" : "Owner"}
                value={current.owner}
                onValueChange={(owner) => change(account.id, { ...current, owner })}
                options={[
                  { value: "", label: ko ? "조직 선택" : "Choose an organization" },
                  ...organizations.map((org) => ({ value: org.id, label: org.name })),
                ]}
              />
            </Label>
            {organizations.map((org) => (
              <Checkbox
                key={org.id}
                checked={current.scope.includes(org.id)}
                onChange={(checked) =>
                  change(account.id, {
                    ...current,
                    scope: checked
                      ? [...current.scope, org.id]
                      : current.scope.filter((id) => id !== org.id),
                  })
                }
              >
                {org.name}
              </Checkbox>
            ))}
          </fieldset>
        );
      })}
    </>
  );
}
