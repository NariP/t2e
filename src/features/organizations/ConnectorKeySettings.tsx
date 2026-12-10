import { useState } from "react";
import { Button } from "../../components/ui/button";
import { Label } from "../../components/ui/label";
import { Select } from "../../components/ui/select";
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
  if (!directory) return <output>{error ?? ""}</output>;
  let origin: string;
  try {
    origin = connectorOrigin(ref.origin);
  } catch {
    return null;
  }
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
      onSubmit={(e) => {
        e.preventDefault();
        void updateDirectory((s) => bindConnector(s, ref, service, keyId || undefined))
          .then(() => open(false))
          .catch((err) => notify(String(err)));
      }}
    >
      <p>
        {directory.organizations.find((o) => o.id === ref.organization)?.name} · {origin}
      </p>
      <Label>
        {t("Allow service credentials for this origin", "이 주소에 사용할 서비스")}{" "}
        <Select
          required
          value={service}
          onChange={(e) => {
            selectService(e.target.value);
            selectKey("");
          }}
        >
          <option value="" disabled>
            {t("Choose service", "서비스 선택")}
          </option>
          {[...new Set(eligible.map((a) => a.service))].map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
      </Label>
      <Label>
        {t("Account for this connector", "커넥터 전용 계정")}{" "}
        <Select value={keyId} onChange={(e) => selectKey(e.target.value)}>
          <option value="">{t("Use organization default", "조직 기본값 사용")}</option>
          {eligible
            .filter((a) => a.service === service)
            .map((a) => (
              <option key={a.id} value={a.id}>
                {a.label} · {a.id.slice(0, 8)}
              </option>
            ))}
        </Select>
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
      {notice && <output>{notice}</output>}
    </form>
  );
}
