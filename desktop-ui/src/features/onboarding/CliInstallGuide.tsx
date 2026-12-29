import { Button } from "@/components/ui/button";
import { PROVIDERS } from "@/lib/providers";
import { textFor } from "@/lib/translation";
import type { RunnerId } from "./model";

type InstallInfo = {
  program: string;
  command: string;
  docsUrl: string;
};

const INSTALL_INFO: Record<RunnerId, InstallInfo> = {
  claude: {
    program: "Claude Code CLI (claude)",
    command: "npm install -g @anthropic-ai/claude-code",
    docsUrl: "https://docs.anthropic.com/en/docs/claude-code/overview",
  },
  codex: {
    program: "Codex CLI (codex)",
    command: "npm install -g @openai/codex",
    docsUrl: "https://github.com/openai/codex",
  },
  gemini: {
    program: "Gemini / Antigravity CLI (agy)",
    command: "agy --version",
    docsUrl: "https://ai.google.dev/gemini-api/docs",
  },
};

export function CliInstallGuide({
  language,
  runner,
  allMissing,
  onRecheck,
  disabled,
}: {
  language: "en" | "ko";
  runner: RunnerId | null;
  allMissing: boolean;
  onRecheck: () => void;
  disabled: boolean;
}) {
  const t = textFor(language);
  const targets: RunnerId[] = runner ? [runner] : PROVIDERS;
  if (!runner && !allMissing) return null;
  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-border bg-secondary/40 p-3 text-[13px]">
      <p className="m-0 font-medium text-foreground">
        {allMissing && !runner
          ? t(
              "No AI CLIs were found on this Mac. Install one below, then check again.",
              "이 Mac에 설치된 AI CLI가 없어요. 아래 안내대로 하나를 설치한 뒤 다시 확인해 주세요.",
            )
          : t(
              "Install the selected CLI first, then check again.",
              "선택한 AI CLI를 먼저 설치한 뒤 다시 확인해 주세요.",
            )}
      </p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {targets.map((id) => {
          const info = INSTALL_INFO[id];
          return (
            <li key={id} className="flex flex-col gap-1">
              <span className="font-medium text-foreground">{info.program}</span>
              <code className="w-fit rounded bg-background px-2 py-0.5 text-[12px]">
                {info.command}
              </code>
              <a
                className="w-fit text-[12px] underline underline-offset-2 text-muted-foreground hover:text-foreground"
                href={info.docsUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {t("Install guide", "설치 문서 열기")}
              </a>
            </li>
          );
        })}
      </ul>
      <div className="flex items-center gap-2">
        <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={onRecheck}>
          {t("Check again", "다시 확인")}
        </Button>
      </div>
    </div>
  );
}
