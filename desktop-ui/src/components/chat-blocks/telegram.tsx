import { TelegramConnect } from "../telegram-connect";
export function ChatTelegram({ org, canExecute }: { org: string; canExecute: boolean }) {
  if (!canExecute)
    return (
      <div className="chat-block">
        <output>텔레그램 연결은 Mac 앱의 대화에서 할 수 있어요.</output>
      </div>
    );
  return (
    <section className="chat-block telegram-block" aria-label="텔레그램 알림 연결">
      <header>
        <strong>텔레그램 알림 연결</strong>
      </header>
      <TelegramConnect org={org} />
    </section>
  );
}
