import { useText } from "@/features/organizations/language";
import { useAction } from "@/lib/use-action";
import { remoteWorkspace } from "@/lib/workspace";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { z } from "zod";
import { Button } from "../ui/button";
import { ErrorLine } from "../ui/error-line";

export const permissionSchema = z.object({ permission: z.literal("accessibility") }).strict();

const NOT_OPENED = {
  en: "Could not open the Accessibility settings.",
  ko: "손쉬운 사용 설정을 열지 못했어요.",
};

export function ChatPermission() {
  const t = useText();
  const { busy, error, run } = useAction<unknown>(null);
  const title = t("Accessibility permission needed", "손쉬운 사용 권한이 필요해요");
  const opensHere = isTauri() && !remoteWorkspace;
  return (
    <section className="chat-block flex flex-col gap-2" aria-label={title}>
      <header className="flex flex-wrap items-center gap-2">
        <strong>{title}</strong>
      </header>
      <div className="my-2 text-[13px] text-muted-foreground">
        {t(
          "Turn on T2E in System Settings → Privacy & Security → Accessibility so it can control Mac apps for you.",
          "시스템 설정 → 개인정보 보호 및 보안 → 손쉬운 사용에서 티투이를 켜면 Mac 앱을 대신 조작할 수 있어요.",
        )}
      </div>
      {opensHere ? (
        <div className="mt-1.5 flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={() =>
              void run(
                () => invoke("open_accessibility_settings"),
                (cause) => cause,
              )
            }
          >
            {t("Open Accessibility Settings", "손쉬운 사용 설정 열기")}
          </Button>
        </div>
      ) : (
        <div className="text-xs text-muted-foreground">
          {t("You can open this setting in the Mac app.", "이 설정은 Mac 앱에서 열 수 있어요.")}
        </div>
      )}
      <ErrorLine error={error} failed={NOT_OPENED} />
    </section>
  );
}
