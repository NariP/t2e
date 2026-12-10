import { useState } from "react";
import { useDirectory } from "../../../src/features/organizations/store";
import { ReadConsole } from "../../../src/features/usage/Billing";
import { Balances } from "../../../src/features/usage/Panel";
import { Select } from "./ui/select";
export function ProviderBalances({
  org,
  active = true,
}: { org: string; openConsole: (url: string, org: string) => void; active?: boolean }) {
  const { directory, error } = useDirectory();
  const [chosen, choose] = useState("");
  const visible = directory?.organizations ?? [];
  const selected =
    org === "all"
      ? visible.some((o) => o.id === chosen)
        ? chosen
        : (directory?.current ?? visible[0]?.id)
      : org;
  if (!active) return null;
  return (
    <section className="tool-pane provider-balances">
      {org === "all" && (
        <Select
          label="잔액을 확인할 조직"
          value={selected ?? ""}
          onValueChange={choose}
          options={visible.map((o) => ({ value: o.id, label: o.name }))}
        />
      )}
      {error && <p role="alert">{error}</p>}
      {selected && (
        <div key={selected}>
          <Balances org={selected} language="ko" />
          <ReadConsole org={selected} ko />
        </div>
      )}
    </section>
  );
}
