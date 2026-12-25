import { useText } from "@/features/organizations/language";
import { mark } from "@/lib/jank-probe";
import { type ComponentType, Suspense, lazy } from "react";
export function deferred<P extends object>(
  load: () => Promise<{ default: ComponentType<P> }>,
): ComponentType<P> {
  const Component = lazy(() => {
    const started = performance.now();
    return load().finally(() => mark("code-load", performance.now() - started));
  });
  return function Deferred(props: P) {
    const t = useText();
    return (
      <Suspense fallback={<output className="tool-pane">{t("Loading…", "불러오는 중…")}</output>}>
        <Component {...props} />
      </Suspense>
    );
  };
}
