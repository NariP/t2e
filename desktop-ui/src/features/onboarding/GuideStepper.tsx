import type { Button } from "@/components/ui/button";
import { textFor } from "@/lib/translation";
export type GuideStep = 1 | 2 | 3 | 4;

const steps = [1, 2, 3, 4] as const;

function segmentState(number: GuideStep, step: GuideStep) {
  if (number === step) return "current";
  return number < step ? "done" : "upcoming";
}

export function GuideStepper({ step, language }: { step: GuideStep; language: "en" | "ko" }) {
  const t = textFor(language);
  const titles = [
    t("Connect AI", "AI 연결"),
    t("Display language", "표시 언어"),
    t("Connect Chrome (optional)", "크롬 연결 (선택)"),
    t("Git profile (optional)", "Git 프로필 (선택)"),
  ];
  const descriptions = [
    t(
      "Which AI subscription would you like to connect on this Mac?",
      "이 Mac에서 사용할 AI 구독을 선택하세요. 로그인은 티투이 전용 프로필에만 저장돼요.",
    ),
    t("Choose your display language.", "앱 화면과 안내 문구에서 사용할 기본 언어를 고르세요."),
    t(
      "Connect a Chrome profile so your AI can help with web tasks in that profile.",
      "Chrome 프로필을 연결하면 AI가 해당 프로필로 웹 작업을 도울 수 있어요.",
    ),
    t(
      "Sign in to GitHub or add a Git author for this organization.",
      "GitHub에 로그인하거나 이 조직에서 쓸 Git 작성자를 추가하세요.",
    ),
  ];
  return (
    <div className="guide-stepper" aria-live="polite">
      <div className="guide-progress-track" aria-hidden="true">
        {steps.map((number) => (
          <span
            key={number}
            className="guide-progress-segment"
            data-state={segmentState(number, step)}
          />
        ))}
      </div>
      <h3 className="guide-step-title">{titles[step - 1]}</h3>
      <p className="guide-step-desc">{descriptions[step - 1]}</p>
    </div>
  );
}

export function GuideActions({
  button: Action,
  step,
  language,
  busy,
  disabled,
  paired,
  ready,
  go,
  connect,
  onContinueLanguage,
  finish,
}: {
  button: typeof Button;
  step: GuideStep;
  language: "en" | "ko";
  busy: boolean;
  disabled: boolean;
  paired: boolean;
  ready: boolean;
  go: (step: GuideStep) => void;
  connect: () => void;
  onContinueLanguage: () => void;
  finish: () => void;
}) {
  const t = textFor(language);
  const previous = { 1: 1, 2: 1, 3: 2, 4: 3 } as const;
  const next = t("Continue", "계속하기");
  const skip = t("Skip", "건너뛰기");
  const start = t("Start now", "지금 바로 시작하기");
  const later = t("Maybe later", "나중에 연결");
  return (
    <div className="guide-actions">
      {step !== 1 && (
        <Action variant="outline" disabled={busy} onClick={() => go(previous[step])}>
          {t("Back", "이전")}
        </Action>
      )}
      {step === 1 && (
        <Action disabled={disabled} onClick={connect}>
          {next}
        </Action>
      )}
      {step === 2 && (
        <Action disabled={busy} onClick={onContinueLanguage}>
          {next}
        </Action>
      )}
      {step === 3 && (
        <Action disabled={busy} onClick={() => go(4)}>
          {paired ? next : skip}
        </Action>
      )}
      {step === 4 && (
        <Action disabled={busy} onClick={finish}>
          {ready ? start : later}
        </Action>
      )}
    </div>
  );
}
