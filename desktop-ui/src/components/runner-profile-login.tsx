import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { notifyFailure } from "@/components/ui/toast";
import { type Text, useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import type { Provider } from "@/lib/providers";
import { cancelProfileLogin, submitProfileLoginCode } from "@/lib/runner-profiles";

export type ActiveLogin = {
  id: string;
  profileId: string;
  state: string;
  url?: string;
};

const loginMessages = (t: Text): Record<string, string> => ({
  starting: t("Getting sign-in ready…", "로그인을 준비하고 있어요…"),
  needs_code: t(
    "Enter the verification code shown in the browser below.",
    "브라우저에 표시된 인증 코드를 아래에 입력해 주세요.",
  ),
});

export function RunnerProfileLoginCard({
  provider,
  login,
  code,
  safeUrl,
  setCode,
  onCancel,
}: {
  provider: Provider;
  login: ActiveLogin;
  code: string;
  safeUrl?: string;
  setCode: (value: string) => void;
  onCancel: () => void;
}) {
  const t = useText();
  return (
    <div className="runner-profile-login">
      <output>
        {loginMessages(t)[login.state] ??
          t("Finish signing in in the browser…", "브라우저에서 로그인을 완료해 주세요…")}
      </output>
      {login.state === "needs_code" && (
        <form
          className="runner-profile-code-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!code.trim()) return;
            void attempt(
              async () => {
                await submitProfileLoginCode(login.id, code.trim());
                setCode("");
              },
              (cause) =>
                notifyFailure(`runner-login-${provider}`, cause, {
                  en: "Could not send the verification code.",
                  ko: "인증 코드를 보내지 못했어요.",
                }),
            );
          }}
        >
          <Input
            aria-label={t("Verification code", "인증 코드")}
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder={t("Paste the verification code", "인증 코드 붙여넣기")}
          />
          <Button type="submit" size="xs" disabled={!code.trim()}>
            {t("Confirm", "확인")}
          </Button>
        </form>
      )}
      <div className="runner-profile-actions">
        {safeUrl && (
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => window.open(safeUrl, "_blank", "noopener,noreferrer")}
          >
            {t("Open link", "링크 열기")}
          </Button>
        )}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => {
            const currentId = login.id;
            onCancel();
            void attempt(
              () => cancelProfileLogin(currentId),
              async (cause) => {
                notifyFailure(`runner-login-${provider}`, cause, {
                  en: "Could not cancel sign-in.",
                  ko: "로그인을 취소하지 못했어요.",
                });
              },
            );
          }}
        >
          {t("Cancel", "취소")}
        </Button>
      </div>
    </div>
  );
}
