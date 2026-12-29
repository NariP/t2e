import { CopyButton } from "@/components/copy-button";
import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { call, nativeWorkspace } from "@/lib/workspace";
import { Copy } from "lucide-react";
import { useState } from "react";
import type { RemoteStatus } from "./remote-settings-policy";
import { Switch } from "./ui/switch";

type Props = {
  status: RemoteStatus | null;
  busy: boolean;
  act: (fn: () => Promise<unknown>) => Promise<void>;
};

export function RemoteExternalCard({ status, busy, act }: Props) {
  const t = useText();
  const [copyFailed, setCopyFailed] = useState(false);
  const enabled = Boolean(status?.externalEnabled);
  const disabled = busy || !nativeWorkspace || !status;
  const restore = Boolean(status?.externalRestoreOnLaunch);
  const toggle = enabled
    ? t("Turn off external connection", "외부 연결 끄기")
    : t("Turn on external connection", "외부 연결 켜기");
  const start = t("Start external connection when the app opens", "앱을 열 때 외부 연결 자동 시작");
  const copy = t("Copy external address", "외부 주소 복사");
  return (
    <section className="settings-section">
      <div className="settings-group-head">
        <div className="settings-head-group">
          <h3>{t("External connection", "외부 연결")}</h3>
          <p className="settings-hint">
            {t(
              "Tailscale Funnel publishes a public address for Poppy and MCP while keeping the phone web screen private. Make sure HTTPS and Funnel are turned on in your Tailscale admin settings first.",
              "Tailscale Funnel로 Poppy와 MCP용 주소를 공개하고 휴대폰 웹 화면은 비공개로 유지해요. 먼저 Tailscale 관리자 설정(DNS · Access Controls)에서 HTTPS와 Funnel이 켜져 있는지 확인해 주세요.",
            )}
          </p>
        </div>
      </div>
      <div className="settings-card">
        <div className="settings-row">
          <div className="settings-label">
            <span>{toggle}</span>
            {status?.externalUrl && (
              <small>
                {status.externalUrl}
                <CopyButton
                  variant="ghost"
                  size="icon-xs"
                  text={status.externalUrl}
                  aria-label={copy}
                  title={copy}
                  onCopied={() => setCopyFailed(false)}
                  onFailure={() => setCopyFailed(true)}
                >
                  <Copy />
                </CopyButton>
                {copyFailed && <ErrorLine>{t("Could not copy.", "복사하지 못했어요.")}</ErrorLine>}
              </small>
            )}
            {status?.externalRestoreError && <ErrorLine>{status.externalRestoreError}</ErrorLine>}
          </div>
          <Switch
            label={toggle}
            checked={enabled}
            disabled={disabled}
            onChange={(enabled) => void act(() => call("remote_external_enable", { enabled }))}
          />
        </div>
        <div className="settings-row">
          <span className="settings-label">{start}</span>
          <Switch
            label={start}
            checked={restore}
            disabled={disabled || !(enabled || restore)}
            onChange={(enabled) => void act(() => call("remote_external_restore", { enabled }))}
          />
        </div>
      </div>
    </section>
  );
}
