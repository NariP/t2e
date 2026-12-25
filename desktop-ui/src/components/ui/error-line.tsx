import { useText } from "@/features/organizations/language";
import { type Copy, displayLanguage, errorText, ignoreOptional } from "@/lib/error-text";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { cn } from "cn";
import { Component, type ReactNode } from "react";
import { Button } from "./button";
import "./error-line.css";

const ACCESSIBILITY_PATTERN =
  /PERM_DENIED|Privacy_Accessibility|Accessibility.*permission|System Settings.*Accessibility/iu;

function isAccessibilityError(error: unknown) {
  if (typeof error === "string") return ACCESSIBILITY_PATTERN.test(error);
  if (error instanceof Error) return ACCESSIBILITY_PATTERN.test(error.message);
  if (typeof error === "object" && error !== null) {
    const raw = JSON.stringify(error);
    return ACCESSIBILITY_PATTERN.test(raw);
  }
  return false;
}

function AccessibilityButton() {
  const t = useText();
  if (!isTauri()) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      onClick={() => {
        ignoreOptional(invoke("open_accessibility_settings"));
      }}
    >
      {t("Open Accessibility Settings", "손쉬운 사용 설정 열기")}
    </Button>
  );
}

export function ErrorDetail({ detail }: { detail?: string }) {
  if (!detail) return null;
  return (
    <details className="error-detail">
      <summary>{displayLanguage() === "en" ? "Details" : "자세히"}</summary>
      <pre>{detail}</pre>
    </details>
  );
}

export function ErrorLine({
  children,
  error,
  failed,
  onRetry,
  retryLabel,
  className,
}: {
  children?: ReactNode;
  error?: unknown;
  failed?: Copy;
  onRetry?: () => void;
  retryLabel?: string;
  className?: string;
}) {
  if (children)
    return (
      <span className="error-line" role="alert">
        {children}
      </span>
    );
  if (error == null || error === "" || error === false) return null;
  const { text, detail } = errorText(error, failed);
  const showAccessibility = isAccessibilityError(error) || isAccessibilityError(text);
  return (
    <div className={cn("error-line", className)}>
      <p role="alert">{text}</p>
      {(onRetry || showAccessibility) && (
        <div className="flex flex-wrap items-center gap-2">
          {onRetry && (
            <Button type="button" variant="outline" size="xs" onClick={onRetry}>
              {retryLabel ?? (displayLanguage() === "en" ? "Try again" : "다시 시도")}
            </Button>
          )}
          {showAccessibility && <AccessibilityButton />}
        </div>
      )}
      <ErrorDetail detail={detail} />
    </div>
  );
}

export class ScreenFallback extends Component<
  { failed: Copy; children: ReactNode; onError?: () => void; onRetry?: () => void },
  { error: unknown; failed: boolean }
> {
  state = { error: null as unknown, failed: false };
  static getDerivedStateFromError(error: unknown) {
    return { error, failed: true };
  }
  componentDidCatch() {
    this.props.onError?.();
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <ErrorLine
        className="error-screen"
        error={this.state.error ?? "render failed"}
        failed={this.props.failed}
        onRetry={this.props.onRetry ?? (() => this.setState({ error: null, failed: false }))}
      />
    );
  }
}
