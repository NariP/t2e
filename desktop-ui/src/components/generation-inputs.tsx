import { attempt, attemptSync } from "@/lib/attempt";
import type { ApiSpec } from "@/lib/connector-spec";
import { errorMessage } from "@/lib/error-text";
import { withKeys } from "@/lib/keys";
import { useState } from "react";
import { Button } from "./ui/button";
import { FileButton } from "./ui/file-button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";
export type GenerationMedia = { role: string; url: string; name?: string };
export function GenerationInputs({
  api,
  model,
  options,
  onOptions,
  media,
  onMedia,
}: {
  api: ApiSpec;
  model: string;
  options: Record<string, unknown>;
  onOptions: (v: Record<string, unknown>) => void;
  media: GenerationMedia[];
  onMedia: (v: GenerationMedia[]) => void;
}) {
  const [role, setRole] = useState("reference_image");
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const roles = api.mediaRoles || [];
  const selected = roles.find((r) => r.role === role) || roles[0];
  const selectedRole = selected?.role ?? role;
  const selectedKind = selected?.kind;
  function add(rows: GenerationMedia[]) {
    setError("");
    const next = [...media, ...rows];
    if (next.reduce((n, r) => n + r.url.length, 0) > 32_000_000) {
      setError("참조 미디어는 합계 24MB 이하로 첨부하세요.");
      return;
    }
    for (const r of roles) {
      if (next.filter((m) => m.role === r.role).length > r.max) {
        setError(`${r.label}은 최대 ${r.max}개예요.`);
        return;
      }
    }
    const hasFrame = next.some((m) => m.role.endsWith("frame"));
    if (hasFrame && next.some((m) => m.role.startsWith("reference_"))) {
      setError("첫·끝 프레임과 참조 미디어는 함께 사용할 수 없어요.");
      return;
    }
    onMedia(next);
    setUrl("");
  }
  return (
    <details className="generation-inputs">
      <summary>생성 옵션 · 참조 미디어</summary>
      <div className="generation-options">
        {api.inputFields
          ?.filter((f) => !f.models?.length || f.models.includes(model))
          .map((f) => (
            <label key={f.key}>
              {f.label}
              <Select
                label={f.label}
                value={options[f.key] === undefined ? "default" : JSON.stringify(options[f.key])}
                onValueChange={(value) => {
                  const next = { ...options };
                  if (value === "default") delete next[f.key];
                  else next[f.key] = JSON.parse(value);
                  onOptions(next);
                }}
                options={[
                  { value: "default", label: "기본값" },
                  ...f.choices.map((v) => ({ value: JSON.stringify(v), label: String(v) })),
                ]}
              />
            </label>
          ))}
      </div>
      {!!roles.length && (
        <>
          <div className="generation-media-controls">
            <Select
              label="참조 역할"
              value={selectedRole}
              onValueChange={setRole}
              options={roles.map((r) => ({ value: r.role, label: r.label }))}
            />
            <FileButton
              multiple
              label="참조 미디어 첨부"
              accept={
                selectedKind === "image"
                  ? "image/png,image/jpeg,image/webp"
                  : selectedKind === "video"
                    ? "video/mp4,video/quicktime"
                    : "audio/mpeg,audio/wav,audio/x-wav"
              }
              onFiles={(files) =>
                void attempt(
                  async () => {
                    const rows = await Promise.all(
                      files.map(
                        (file) =>
                          new Promise<GenerationMedia>((resolve, reject) => {
                            if (file.size > 16 * 1024 * 1024) {
                              reject(Error("파일 하나는 16MB 이하로 첨부하세요."));
                              return;
                            }
                            const reader = new FileReader();
                            reader.onerror = () => reject(Error("파일을 읽지 못했어요."));
                            reader.onload = () =>
                              resolve({
                                role: selectedRole,
                                url: String(reader.result),
                                name: file.name,
                              });
                            reader.readAsDataURL(file);
                          }),
                      ),
                    );
                    add(rows);
                  },
                  (err) => {
                    setError(errorMessage(err, "입력 파일을 불러오지 못했어요."));
                  },
                )
              }
            >
              파일 선택
            </FileButton>
          </div>
          <div className="generation-media-url">
            <Input
              aria-label="참조 파일 주소"
              placeholder="또는 HTTPS 파일 주소"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
            />
            <Button
              variant="outline"
              size="sm"
              type="button"
              disabled={!url.trim()}
              onClick={() => {
                attemptSync(
                  () => {
                    const value = new URL(url);
                    if (value.protocol !== "https:" || value.username || value.password)
                      throw Error();
                    add([{ role: selectedRole, url: value.href }]);
                  },
                  () => {
                    setError("HTTPS 파일 주소를 입력해 주세요.");
                  },
                );
              }}
            >
              추가
            </Button>
          </div>
          <ul>
            {withKeys(media, (m) => `${m.role}:${m.url.slice(0, 200)}`).map(
              ({ key, item: m }, i) => (
                <li key={key}>
                  <span>
                    {roles.find((r) => r.role === m.role)?.label} · {m.name || "파일 주소"}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon-xs"
                    type="button"
                    aria-label={`참조 ${i + 1} 제거`}
                    onClick={() => onMedia(media.filter((_, n) => n !== i))}
                  >
                    ×
                  </Button>
                </li>
              ),
            )}
          </ul>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
