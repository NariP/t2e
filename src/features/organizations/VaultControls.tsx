import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import { attempt } from "../../lib/attempt";
import { useText } from "./language";
type Vault = { initialized: boolean; locked: boolean; count: number };
export function VaultControls() {
  const t = useText();
  const [vault, setVault] = useState<Vault | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function run(action: "status" | "initialize" | "lock" | "unlock") {
    if (busy) return;
    setBusy(true);
    setError("");
    await attempt(
      async () => setVault(await invoke<Vault>("vault_control", { action })),
      async (e) => setError(String(e)),
      async () => setBusy(false),
    );
  }
  return (
    <div>
      <Button variant="outline" disabled={busy} onClick={() => void run("status")}>
        {t("Local vault", "로컬 금고")}
      </Button>
      {vault && (
        <>
          <output>
            {vault.initialized
              ? t(`${vault.count} encrypted entries`, `암호화된 항목 ${vault.count}개`)
              : t("Vault has not been initialized.", "아직 금고를 초기화하지 않았어요.")}
          </output>
          <Button
            disabled={busy}
            onClick={() =>
              void run(!vault.initialized ? "initialize" : vault.locked ? "unlock" : "lock")
            }
          >
            {!vault.initialized
              ? t("Initialize vault", "금고 시작")
              : vault.locked
                ? t("Unlock vault", "금고 잠금 해제")
                : t("Lock vault", "금고 잠그기")}
          </Button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
