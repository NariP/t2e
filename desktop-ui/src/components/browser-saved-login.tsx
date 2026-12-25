import { ErrorLine } from "@/components/ui/error-line";
import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { call } from "@/lib/workspace";
import { useEffect, useState } from "react";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./ui/dialog";
import { Select } from "./ui/select";
type Preview = {
  url: string;
  ticket: string;
  accounts: { id: string; label: string; identity: string; org: string }[];
};
export function BrowserSavedLogin({
  org,
  tab,
  onClose,
}: { org: string; tab: string; onClose: () => void }) {
  const t = useText();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [account, setAccount] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  useEffect(() => {
    let live = true;
    void call("browser_login_accounts", { org, tab })
      .then((p) => {
        if (live) {
          setPreview(p);
          const [only, ...others] = p.accounts;
          if (only && !others.length) setAccount(only.id);
        }
      })
      .catch((e) => {
        if (live)
          setError(
            errorMessage(
              e,
              t("Couldn't load saved sign-ins.", "저장된 로그인을 불러오지 못했어요."),
            ),
          );
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [org, tab, t]);
  async function fill() {
    if (!preview || !account) return;
    setBusy(true);
    setError("");
    await attempt(
      async () => {
        await call("browser_login_fill", { org, tab, accountId: account, ticket: preview.ticket });
        setDone(true);
      },
      (e) => {
        setError(
          errorMessage(
            e,
            t("Couldn't fill in the sign-in details.", "로그인 정보를 입력하지 못했어요."),
          ),
        );
        setPreview(null);
      },
      () => {
        setBusy(false);
      },
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="browser-autofill-dialog" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{t("Sign in from the vault", "금고에서 로그인 입력")}</DialogTitle>
          <DialogDescription>
            {t(
              "Uses a saved account that matches the current site.",
              "현재 사이트와 일치하는 저장된 계정을 사용해요.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="browser-autofill-body">
          {busy && <output>{t("Checking…", "확인 중…")}</output>}
          {preview && !done && (
            <>
              <p className="browser-autofill-destination">
                {t("Site to fill", "입력할 사이트")} <strong>{new URL(preview.url).origin}</strong>
              </p>
              {preview.accounts.length ? (
                <Select
                  label={t("Saved sign-in account", "저장된 로그인 계정")}
                  value={account}
                  onValueChange={setAccount}
                  disabled={busy}
                  options={preview.accounts.map((a) => ({
                    value: a.id,
                    label: `${a.identity} · ${a.org}`,
                  }))}
                />
              ) : (
                <p>
                  {t(
                    "No saved password matches this site and account tag.",
                    "이 사이트와 계정 태그에 맞는 저장된 비밀번호가 없어요.",
                  )}
                </p>
              )}
              <p className="browser-autofill-help">
                {t(
                  "The password goes into the sign-in field without showing in the chat. Press the site's sign-in button to finish.",
                  "비밀번호는 대화에 표시하지 않고 로그인 칸에 넣어요. 사이트의 로그인 버튼을 눌러 완료해 주세요.",
                )}
              </p>
            </>
          )}
          {done && (
            <output>
              {t(
                "Sign-in details filled in. Finish signing in and any extra verification on the site.",
                "로그인 정보를 입력했어요. 사이트에서 로그인과 추가 인증을 완료해 주세요.",
              )}
            </output>
          )}
          <ErrorLine>{error}</ErrorLine>
          <div className="browser-session-actions">
            <Button variant="outline" disabled={busy} onClick={onClose}>
              {done ? t("Check site", "사이트 확인") : t("Close", "닫기")}
            </Button>
            {!done && preview && (
              <Button disabled={busy || !account} onClick={() => void fill()}>
                {t("Fill sign-in details", "로그인 정보 입력")}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
