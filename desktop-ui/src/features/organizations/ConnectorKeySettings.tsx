import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { attemptSync } from "@/lib/attempt";
import { useState } from "react";
import {
  type BindingContext,
  bindConnector,
  connectorOrigin,
  forgetBinding,
} from "./connector-policy";
import { useText } from "./language";
import { updateDirectory, useDirectory } from "./store";

export function ConnectorKeySettings(ref: BindingContext) {
  const t = useText();
  const { directory, error } = useDirectory();
  const saved = directory?.connectorBindings?.find(
    (b) => b.connectorId === ref.connectorId && b.organization === ref.organization,
  );
  const [opened, open] = useState(false);
  const [service, selectService] = useState("");
  const [keyId, selectKey] = useState("");
  const [notice, notify] = useState("");
  if (!directory)
    return <output className="text-[13px] text-muted-foreground">{error ?? ""}</output>;
  const origin = attemptSync(
    () => connectorOrigin(ref.origin),
    () => null,
  );
  if (origin === null) return null;
  const eligible = directory.accounts.filter(
    (a) => !a.archived && !a.needsReconnect && a.scope.includes(ref.organization),
  );
  if (!opened)
    return (
      <Button
        variant="outline"
        onClick={() => {
          selectService(saved?.service ?? "");
          selectKey(saved?.keyId ?? "");
          open(true);
        }}
      >
        {t("Connector credentials", "커넥터 자격 설정")}
      </Button>
    );
  return (
    <form
      className="flex flex-col items-start gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void updateDirectory((s) => bindConnector(s, ref, service, keyId || undefined))
          .then(() => open(false))
          .catch((err) => notify(String(err)));
      }}
    >
      <p className="text-[13px] leading-relaxed text-muted-foreground">
        {directory.organizations.find((o) => o.id === ref.organization)?.name} · {origin}
      </p>
      <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
        {t("Allow service credentials for this origin", "이 주소에 사용할 서비스")}{" "}
        <Select
          required
          label={t("Allow service credentials for this origin", "이 주소에 사용할 서비스")}
          value={service}
          onValueChange={(next) => {
            selectService(next);
            selectKey("");
          }}
          options={[
            { value: "", label: t("Choose service", "서비스 선택"), disabled: true },
            ...[...new Set(eligible.map((a) => a.service))].map((s) => ({ value: s, label: s })),
          ]}
        />
      </Label>
      <Label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
        {t("Account for this connector", "커넥터 전용 계정")}{" "}
        <Select
          label={t("Account for this connector", "커넥터 전용 계정")}
          value={keyId}
          onValueChange={selectKey}
          options={[
            { value: "", label: t("Use organization default", "조직 기본값 사용") },
            ...eligible
              .filter((a) => a.service === service)
              .map((a) => ({ value: a.id, label: `${a.label} · ${a.id.slice(0, 8)}` })),
          ]}
        />
      </Label>
      <Button type="submit" disabled={!service}>
        {t("Save credential binding", "자격 연결 저장")}
      </Button>
      {saved && (
        <Button
          variant="outline"
          onClick={() =>
            void updateDirectory((s) => forgetBinding(s, ref))
              .then(() => open(false))
              .catch((err) => notify(String(err)))
          }
        >
          {t("Disconnect credentials", "자격 연결 해제")}
        </Button>
      )}
      <Button variant="ghost" onClick={() => open(false)}>
        {t("Cancel", "취소")}
      </Button>
      {notice && <output className="text-[13px] text-muted-foreground">{notice}</output>}
    </form>
  );
}
