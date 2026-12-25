import { ErrorLine } from "@/components/ui/error-line";
import { type Text, useText } from "@/features/organizations/language";
import { errorMessage } from "@/lib/error-text";
import { visibleIn } from "@/lib/orgs";
import { signals } from "@/lib/signals";
import { useAction } from "@/lib/use-action";
import { call, nativeWorkspace, remoteWorkspace } from "@/lib/workspace";
import { LockKeyhole, ShieldCheck, UnlockKeyhole } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { Fold } from "./ui/accordion";
import { Button } from "./ui/button";

type Status = {
  store: { initialized: boolean; locked: boolean; encryptedItems: number };
  migrated: number;
  pending: { id: string; org: string; label: string }[];
};

function getVaultView(t: Text, { store, migrated }: Status) {
  if (!store.initialized)
    return {
      action: "initialize",
      label: t("Start vault", "금고 시작"),
      description: t(
        "Starting the vault encrypts keys and passwords and saves them on this Mac.",
        "금고를 시작하면 키와 비밀번호를 암호화해 이 Mac에 저장해요.",
      ),
    };
  if (store.locked)
    return {
      action: "unlock",
      label: t("Unlock", "잠금 해제"),
      description: t(
        "While locked, automatic collection and saved keys stop too.",
        "잠긴 동안 자동 수집과 저장된 키 사용도 멈춰요.",
      ),
    };
  return {
    action: "lock",
    label: t("Lock", "잠그기"),
    description: t(
      "Encrypted items: {count} · Used without a keychain approval for each item.",
      "암호화 저장 {count}개 · 항목별 키체인 승인 없이 사용해요.",
      { count: migrated },
    ),
  };
}
const failedStorage = {
  en: "Could not change where things are stored.",
  ko: "저장 위치를 바꾸지 못했어요.",
};

export function VaultStorage({ org }: { org: string }) {
  const t = useText();
  const [status, setStatus] = useState<Status | null>(null);
  const { busy, error, run: execute, setError } = useAction("");
  const [expanded, setExpanded] = useState(false);
  const local = nativeWorkspace && !remoteWorkspace;
  const refresh = () => {
    void call("local_vault_status")
      .then(setStatus)
      .catch((e) => setError(errorMessage(e, failedStorage)));
  };
  const refreshNow = useEffectEvent(refresh);
  useEffect(() => {
    if (local) refreshNow();
  }, [local]);
  signals.vaultChange.useOn(refresh, local);
  async function run(action: string, id?: string) {
    if (busy) return;
    await execute(
      async () => {
        setStatus(await call("local_vault_action", { action, id: id ?? null }));
      },
      (e) => errorMessage(e, failedStorage),
    );
  }
  if (!nativeWorkspace || remoteWorkspace) return null;
  const pending = status?.pending.filter((a) => visibleIn(a.org, org)) ?? [];
  const view = status && getVaultView(t, status);
  const canMigrate = !busy && status?.store.initialized && !status.store.locked;
  return (
    <div className="vault-storage">
      <div className="vault-storage-heading">
        <span className="icon-label">
          <ShieldCheck size={16} />
          <strong>{t("T2E encrypted vault", "티투이 암호화 금고")}</strong>
        </span>
        {status && view && (
          <Button variant="ghost" disabled={busy} onClick={() => void run(view.action)}>
            {status.store.locked ? <UnlockKeyhole size={15} /> : <LockKeyhole size={15} />}
            {view.label}
          </Button>
        )}
      </div>
      <p>{view?.description ?? t("Checking status…", "상태 확인 중…")}</p>
      <p className="vault-storage-detail">
        {t(
          "The keychain protects only the vault key. Normal use shows no approval prompts. This setting applies to every account tag.",
          "키체인은 금고 열쇠 하나만 보호해요. 일반 사용 중에는 승인 창을 띄우지 않아요. 이 설정은 모든 계정 태그에 적용돼요.",
        )}
      </p>
      {!!pending.length && (
        <Fold
          open={expanded}
          onOpenChange={setExpanded}
          title={t("Import existing items · {count}", "기존 항목 가져오기 · {count}개", {
            count: pending.length,
          })}
        >
          <div className="vault-storage-migration">
            <p>
              {t(
                "Try importing without approval first. Items left over ask for the old keychain approval only when you press Import on each. The old originals are kept.",
                "먼저 승인 없이 가져오기를 시도하세요. 남은 항목은 각각 가져오기를 눌렀을 때만 이전 키체인 승인을 요청해요. 이전 원본은 보존해요.",
              )}
            </p>
            <Button variant="outline" disabled={!canMigrate} onClick={() => void run("migrate")}>
              {t("Import without approval", "승인 없이 가져오기")}
            </Button>
            <ul>
              {pending.map((a) => (
                <li key={a.id}>
                  <span>
                    {a.label}
                    <small>{a.org}</small>
                  </span>
                  <Button
                    variant="ghost"
                    disabled={!canMigrate}
                    onClick={() => void run("import-one", a.id)}
                  >
                    {t("Import", "가져오기")}
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        </Fold>
      )}
      {busy && <output>{t("Working on the vault…", "금고 작업 중…")}</output>}
      <ErrorLine>{error}</ErrorLine>
    </div>
  );
}
