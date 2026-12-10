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
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        {ko
          ? "계정 이름과 사용 범위를 등록한 뒤 인증을 다시 연결해 주세요."
          : "Register account names and scopes, then reconnect each credential."}
      </p>
      {accounts.map((account) => {
        const current = selected(account);
        return (
          <fieldset
            key={account.id}
            className="flex flex-col items-start gap-3 self-stretch rounded-lg border border-border p-3"
          >
            <legend className="px-1 text-[13px] font-medium">
              {account.label} · {account.service}
            </legend>
            <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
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
