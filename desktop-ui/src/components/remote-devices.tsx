import { useText } from "@/features/organizations/language";
import type { Project } from "@/lib/workspace";
import { type RemoteDevice, pairingMetaText } from "./remote-settings-policy";
import { Button } from "./ui/button";

export function RemoteDevices({
  devices,
  projects,
  busy,
  onRevoke,
}: {
  devices: RemoteDevice[];
  projects: Project[];
  busy: boolean;
  onRevoke: (id: string) => void;
}) {
  const t = useText();
  return (
    <section className="settings-section">
      <div className="settings-group-head">
        <div className="settings-head-group">
          <h3>{t("Connected devices", "연결된 기기")}</h3>
        </div>
      </div>
      <div className="settings-card">
        {!devices.length ? (
          <div className="settings-row">
            <p className="settings-hint">{t("No connected devices.", "연결된 기기가 없어요.")}</p>
          </div>
        ) : (
          devices.map((d) => (
            <div className="settings-row" key={d.id}>
              <div className="settings-label">
                <span>{d.name}</span>
                <small>{pairingMetaText(t, d, projects)}</small>
              </div>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => onRevoke(d.id)}>
                {t("Disconnect", "연결 해제")}
              </Button>
            </div>
          ))
        )}
      </div>
    </section>
  );
}
