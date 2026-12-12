export type GuideStep = 1 | 2 | 3;

const steps = [1, 2, 3] as const;

export function GuideStepper({ step, ko }: { step: GuideStep; ko: boolean }) {
  const labels = ko
    ? ["AI 연결", "언어", "크롬(선택)"]
    : ["Connect AI", "Language", "Chrome (optional)"];
  const titles = ko
    ? ["AI 연결", "표시 언어", "크롬 연결 (선택)"]
    : ["Connect AI", "Display language", "Connect Chrome (optional)"];
  const remaining = ko
    ? ["2단계 남음", "1단계 남음", "마지막 단계"]
    : ["2 steps left", "1 step left", "Final step"];
  return (
    <div className="guide-stepper">
      <div className="guide-stepper-meta" aria-live="polite">
        <strong>
          {step} / 3 · {titles[step - 1]}
        </strong>
        <span>{remaining[step - 1]}</span>
      </div>
      <div className="guide-progress-track" aria-hidden="true">
        {steps.map((number) => {
          if (number === step)
            return <span key={number} className="guide-progress-segment" data-state="current" />;
          return (
            <span
              key={number}
              className="guide-progress-segment"
              data-state={number < step ? "done" : "upcoming"}
            />
          );
        })}
      </div>
      <ol className="guide-steps" aria-label={ko ? "연결 단계" : "Setup steps"}>
        {steps.map((number) => (
          <li key={number} aria-current={number === step ? "step" : undefined}>
            {number}. {labels[number - 1]}
          </li>
        ))}
      </ol>
    </div>
  );
}
