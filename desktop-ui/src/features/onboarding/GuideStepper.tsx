export type GuideStep = 1 | 2 | 3;

const steps = [1, 2, 3] as const;

function segmentState(number: GuideStep, step: GuideStep) {
  if (number === step) return "current";
  return number < step ? "done" : "upcoming";
}

export function GuideStepper({ step, ko }: { step: GuideStep; ko: boolean }) {
  const titles = ko
    ? ["AI 연결", "표시 언어", "크롬 연결 (선택)"]
    : ["Connect AI", "Display language", "Connect Chrome (optional)"];
  const descriptions = ko
    ? [
        "이 Mac에서 사용할 AI 구독을 선택하세요. 로그인은 티투이 전용 프로필에만 저장돼요.",
        "앱 화면과 안내 문구에서 사용할 기본 언어를 고르세요.",
        "Chrome 프로필을 연결하면 AI가 해당 프로필로 웹 작업을 도울 수 있어요.",
      ]
    : [
        "Which AI subscription would you like to connect on this Mac?",
        "Choose your display language.",
        "Connect a Chrome profile so your AI can help with web tasks in that profile.",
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
