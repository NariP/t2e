import { useDisplayLanguage, useText } from "@/features/organizations/language";
import { notificationDeclarations } from "#notification-declarations";
import { TelegramConnect } from "../telegram-connect";
export function ChatTelegram({ org, canExecute }: { org: string; canExecute: boolean }) {
  const t = useText();
  const service = notificationDeclarations.telegram.names[useDisplayLanguage()];
  if (!canExecute)
    return (
      <div className="chat-block">
        <output>
          {t(
            "You can connect {service} in a chat in the Mac app.",
            "{service} 연결은 Mac 앱의 대화에서 할 수 있어요.",
            { service },
          )}
        </output>
      </div>
    );
  return (
    <section
      className="chat-block"
      aria-label={t("Connect {service} notifications", "{service} 알림 연결", { service })}
    >
      <header>
        <strong>{t("Connect {service} notifications", "{service} 알림 연결", { service })}</strong>
      </header>
      <TelegramConnect org={org} />
    </section>
  );
}
