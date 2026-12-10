import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { visibleIn } from "@/lib/orgs";
import { signals } from "@/lib/signals";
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

export function VaultStorage({ org }: { org: string }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const local = nativeWorkspace && !remoteWorkspace;
  const refresh = () => {
    void call<Status>("local_vault_status")
      .then(setStatus)
      .catch((e) => setError(errorMessage(e, "저장 위치를 바꾸지 못했어요.")));
  };
  const refreshNow = useEffectEvent(refresh);
  useEffect(() => {
    if (local) refreshNow();
  }, [local]);
  signals.vaultChange.useOn(refresh, local);
  async function run(action: string, id?: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        setStatus(await call<Status>("local_vault_action", { action, id: id ?? null }));
        signals.vaultChange.send();
      },
      (e) => {
        setError(errorMessage(e, "저장 위치를 바꾸지 못했어요."));
      },
      () => {
        setBusy(false);
      },
    );
  }
  if (!nativeWorkspace || remoteWorkspace) return null;
  const pending = status?.pending.filter((a) => visibleIn(a.org, org)) ?? [];
  return (
    <div className="vault-storage">
      <div className="vault-storage-heading">
        <span className="icon-label">
          <ShieldCheck size={16} />
          <strong>티투이 암호화 금고</strong>
        </span>
        {status && (
          <Button
            variant="ghost"
            disabled={busy}
            onClick={() =>
              void run(
                !status.store.initialized ? "initialize" : status.store.locked ? "unlock" : "lock",
              )
            }
          >
            {status.store.locked ? <UnlockKeyhole size={15} /> : <LockKeyhole size={15} />}
            {!status.store.initialized ? "금고 시작" : status.store.locked ? "잠금 해제" : "잠그기"}
          </Button>
        )}
      </div>
      <p>
        {!status
          ? "상태 확인 중…"
          : !status.store.initialized
            ? "금고를 시작하면 키와 비밀번호를 암호화해 이 Mac에 저장해요."
            : status.store.locked
              ? "잠긴 동안 자동 수집과 저장된 키 사용도 멈춰요."
              : `암호화 저장 ${status.migrated}개 · 항목별 키체인 승인 없이 사용해요.`}
      </p>
      <p className="vault-storage-detail">
        키체인은 금고 열쇠 하나만 보호해요. 일반 사용 중에는 승인 창을 띄우지 않아요. 이 설정은 모든
        계정 태그에 적용돼요.
      </p>
      {!!pending.length && (
        <Fold
          open={expanded}
          onOpenChange={setExpanded}
          title={<>기존 항목 가져오기 · {pending.length}개</>}
        >
          <div className="vault-storage-migration">
            <p>
              먼저 승인 없이 가져오기를 시도하세요. 남은 항목은 각각 가져오기를 눌렀을 때만 이전
              키체인 승인을 요청해요. 이전 원본은 보존해요.
            </p>
            <Button
              variant="outline"
              disabled={busy || !status?.store.initialized || status.store.locked}
              onClick={() => void run("migrate")}
            >
              승인 없이 가져오기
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
                    disabled={busy || !status?.store.initialized || status.store.locked}
                    onClick={() => void run("import-one", a.id)}
                  >
                    가져오기
                  </Button>
                </li>
              ))}
            </ul>
          </div>
        </Fold>
      )}
      {busy && <output>금고 작업 중…</output>}
      {error && (
        <p role="alert" className="workspace-error">
          {error}
        </p>
      )}
    </div>
  );
}
