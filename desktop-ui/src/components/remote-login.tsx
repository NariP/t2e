import { useText } from "@/features/organizations/language";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

export function RemoteConnecting({ notice }: { notice: string }) {
  const t = useText();
  return (
    <main className="remote-login">
      <output>{notice || t("Connecting to the Mac…", "Mac에 연결하고 있어요…")}</output>
    </main>
  );
}

type PairingProps = {
  name: string;
  onName: (name: string) => void;
  code: string;
  onCode: (code: string) => void;
  busy: boolean;
  notice: string;
  error: string;
  onPair: () => void;
};

export function RemotePairing(props: PairingProps) {
  const t = useText();
  const { name, onName, code, onCode, busy, notice, error, onPair } = props;
  return (
    <main className="remote-login">
      <img src="/brand/t2e-face-128.webp" alt={t("T2E", "티투이")} width={64} height={64} />
      <h1>{"T2E" as const}</h1>
      <p>
        {t("Enter the pairing code made on your Mac.", "Mac에서 만든 연결 코드를 입력해 주세요.")}
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onPair();
        }}
      >
        <label>
          {t("Device name", "기기 이름")}
          <Input
            value={name}
            onChange={(e) => onName(e.target.value)}
            maxLength={80}
            autoComplete="off"
          />
        </label>
        <label>
          {t("8-digit pairing code", "8자리 연결 코드")}
          <Input
            value={code}
            onChange={(e) => onCode(e.target.value.replace(/\D/g, "").slice(0, 8))}
            inputMode="numeric"
            pattern="[0-9]{8}"
            autoComplete="one-time-code"
            required
          />
        </label>
        <Button disabled={busy || code.length !== 8}>{t("Connect", "연결")}</Button>
      </form>
      {notice && <output>{notice}</output>}
      {error && <p role="alert">{error}</p>}
      <p>
        {t(
          "Both the Mac and the phone must be on Tailscale.",
          "Mac과 휴대폰 모두 Tailscale에 연결되어 있어야 해요.",
        )}
      </p>
    </main>
  );
}

export function RemoteMissingChat({ onBack }: { onBack: () => void }) {
  const t = useText();
  return (
    <main className="remote-login">
      <h1>{t("Can't open this chat", "이 대화를 열 수 없어요")}</h1>
      <p>
        {t(
          "The chat was deleted or this device can't access its project.",
          "대화가 삭제됐거나 이 기기에 해당 프로젝트 접근 권한이 없어요.",
        )}
      </p>
      <Button onClick={onBack}>{t("My chats", "내 대화 목록")}</Button>
    </main>
  );
}
