import { attempt } from "@/lib/attempt";
import { validateDiagram } from "@/lib/chat-blocks";
import DOMPurify from "dompurify";
import { useEffect, useState } from "react";

let queue: Promise<unknown> = Promise.resolve();
let serial = 0;
const nextId = () => {
  serial += 1;
  return `t2e-diagram-${serial}`;
};
const loadMermaid = async () => (await import("mermaid")).default;
const cache = new Map<string, string>();
export default function ChatDiagram({ source }: { source: string }) {
  const [result, setResult] = useState<{ source: string; uri?: string; error?: string }>();
  const [theme, setTheme] = useState(0);
  useEffect(() => {
    const o = new MutationObserver(() => setTheme((n) => n + 1));
    o.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });
    return () => o.disconnect();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 나열한 값이 바뀔 때 다시 실행한다
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      queue = queue
        .catch(() => {})
        .then(async () => {
          if (!alive) return;
          let host: HTMLDivElement | undefined;
          return await attempt(
            async () => {
              const diagram = validateDiagram(source);
              const css = getComputedStyle(document.documentElement);
              const color = (name: string) => css.getPropertyValue(name).trim();
              const colors = {
                primaryColor: color("--status-info-surface"),
                primaryTextColor: color("--foreground"),
                primaryBorderColor: color("--border"),
                lineColor: color("--muted-foreground"),
                background: color("--background"),
                secondaryColor: color("--status-success-surface"),
                tertiaryColor: color("--status-warning-surface"),
              };
              const key = JSON.stringify([source, colors]);
              let uri = cache.get(key);
              if (!uri) {
                const mermaid = await loadMermaid();
                if (!alive) return;
                mermaid.initialize({
                  startOnLoad: false,
                  securityLevel: "strict",
                  theme: "base",
                  themeVariables: colors,
                  htmlLabels: false,
                  flowchart: { htmlLabels: false },
                  maxTextSize: 20000,
                  maxEdges: 200,
                  suppressErrorRendering: true,
                });
                host = document.createElement("div");
                host.className = "chat-diagram-measure";
                document.body.append(host);
                const rendered = await mermaid.render(nextId(), diagram, host);
                const svg = DOMPurify.sanitize(rendered.svg, {
                  USE_PROFILES: { svg: true, svgFilters: true },
                  FORBID_TAGS: ["foreignObject", "script", "a", "image"],
                  FORBID_ATTR: ["href", "xlink:href"],
                });
                uri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
                cache.set(key, uri);
                if (cache.size > 30) {
                  const [oldest] = cache.keys();
                  if (oldest !== undefined) cache.delete(oldest);
                }
              }
              if (alive) setResult({ source, uri });
            },
            (e) => {
              if (alive)
                setResult({
                  source,
                  error:
                    e instanceof Error && e.message.startsWith("도식")
                      ? e.message
                      : "도식을 아직 표시할 수 없어요. 작성이 끝나면 형식을 확인해 주세요.",
                });
            },
            () => {
              host?.remove();
            },
          );
        });
    }, 400);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [source, theme]);
  const current = result?.source === source ? result : undefined;
  return (
    <figure className="chat-block chat-diagram">
      <figcaption>도식</figcaption>
      {current?.uri ? (
        <img src={current.uri} alt="대화 도식. 상세 내용은 도식 원문에서 확인할 수 있어요." />
      ) : (
        <output>{current?.error || "도식 작성 중…"}</output>
      )}
      <details>
        <summary>도식 원문</summary>
        <pre>{source}</pre>
      </details>
    </figure>
  );
}
