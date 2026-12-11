import { Button } from "@/components/ui/button";
import { attempt } from "@/lib/attempt";
import { errorMessage } from "@/lib/error-text";
import { PROVIDERS, providerName } from "@/lib/providers";
import { call, nativeWorkspace } from "@/lib/workspace";
import { useState } from "react";

const FIGMA_PROVIDERS = PROVIDERS.filter((provider) => provider !== "gemini");

const labels: Record<string, string> = {
  connected: "연결 확인",
  authenticated: "로그인 확인 · 도구 호출 미검증",
  login_required: "로그인 필요",
  configured: "등록됨 · 인증 확인 필요",
  disabled: "연결 꺼짐",
  missing: "미등록",
  unknown: "확인하지 못함",
};

export function FigmaConnectionPanel() {
  const [status, setStatus] = useState<Record<string, string> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    await attempt(
      work,
      (e) => {
        setError(errorMessage(e, "금고 작업을 마치지 못했어요."));
      },
      () => {
        setBusy(false);
      },
    );
  }
  return (
    <div className="figma-connection">
      <h3>에이전트 연결</h3>
      <p>
        이 Mac의 Claude Code·Codex에 등록된 Figma 연결을 사용합니다. 태그 전환으로 Figma 로그인
        계정이 바뀌지는 않아요.
      </p>
      <Button
        variant="outline"
        disabled={!nativeWorkspace || busy}
        onClick={() =>
          void run(async () => {
            setStatus(await call<Record<string, string>>("figma_connection_status"));
          })
        }
      >
        연결 상태 확인
      </Button>
      {FIGMA_PROVIDERS.map((provider) => (
        <div className="figma-provider" key={provider}>
          <strong>{providerName(provider, true)}</strong>
          <span>{labels[status?.[provider] || ""] || "확인 전"}</span>
          <Button
            size="sm"
            variant="outline"
            disabled={!nativeWorkspace || busy}
            onClick={() =>
              void run(async () => {
                setStatus(
                  await call<Record<string, string>>("login_figma", {
                    provider,
                  }),
                );
              })
            }
          >
            로그인
          </Button>
        </div>
      ))}
      <p>Figma MCP는 Claude Code·Codex에서 지원합니다.</p>
      <p>
        로그인을 누르면 브라우저에서 계정과 접근 권한을 확인합니다. 연결 후 새 프로젝트 대화에서
        Figma 링크를 붙여 넣어 요청하세요.
      </p>
      {error && (
        <p role="alert" className="workspace-error">
          {error}
        </p>
      )}
    </div>
  );
}
