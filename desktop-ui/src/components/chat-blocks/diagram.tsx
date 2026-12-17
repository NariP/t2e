import { attempt } from "@/lib/attempt";
import { validateDiagram } from "@/lib/chat-blocks";
import { type Size, bestLayout, diagramBox, flowLayouts, sizedSvg } from "@/lib/diagram-fit";
import { errorMessage, optionalRead } from "@/lib/error-text";
import DOMPurify from "dompurify";
import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "../ui/dialog";

type Drawing = Size & { uri: string };

let queue: Promise<unknown> = Promise.resolve();
let serial = 0;
const nextId = () => {
  serial += 1;
  return `t2e-diagram-${serial}`;
};
const loadMermaid = async () => (await import("mermaid")).default;
const cache = new Map<string, Drawing>();
function drawn(raw: string): Drawing {
  const clean = DOMPurify.sanitize(raw, {
    USE_PROFILES: { svg: true, svgFilters: true },
    FORBID_TAGS: ["foreignObject", "script", "a", "image"],
    FORBID_ATTR: ["href", "xlink:href"],
  });
  const { svg, width, height } = sizedSvg(clean);
  return { uri: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, width, height };
}
const readTheme = () =>
  `${document.documentElement.className}|${document.documentElement.dataset.theme ?? ""}`;
function DiagramPicture({ drawing }: { drawing: Drawing }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="ghost" className="chat-diagram-open" aria-label="도식 크게 보기">
          <img
            src={drawing.uri}
            alt="대화 도식. 상세 내용은 도식 원문에서 확인할 수 있어요."
            width={drawing.width || undefined}
            height={drawing.height || undefined}
          />
        </Button>
      </DialogTrigger>
      <DialogContent className="chat-diagram-dialog">
        <DialogTitle>도식</DialogTitle>
        <img src={drawing.uri} alt="크게 본 대화 도식" />
      </DialogContent>
    </Dialog>
  );
}
export default function ChatDiagram({ source }: { source: string }) {
  const [result, setResult] = useState<{ source: string; drawing?: Drawing; error?: string }>();
  const figure = useRef<HTMLElement>(null);
  const [theme, setTheme] = useState(readTheme);
  useEffect(() => {
    const o = new MutationObserver(() => setTheme(readTheme));
    o.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class", "data-theme"],
    });
    return () => o.disconnect();
  }, []);
  useEffect(() => {
    let alive = true;
    const timer = setTimeout(() => {
      queue = optionalRead(queue).then(async () => {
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
            const box = diagramBox(figure.current?.clientWidth ?? 0, window.innerHeight);
            const key = JSON.stringify([source, theme, colors, box]);
            let drawing = cache.get(key);
            if (!drawing) {
              const mermaid = await loadMermaid();
              if (!alive) return;
              mermaid.initialize({
                startOnLoad: false,
                securityLevel: "strict",
                theme: "base",
                themeVariables: colors,
                htmlLabels: false,
                flowchart: {
                  htmlLabels: false,
                  wrappingWidth: 130,
                  nodeSpacing: 30,
                  rankSpacing: 32,
                  padding: 8,
                },
                maxTextSize: 20000,
                maxEdges: 200,
                suppressErrorRendering: true,
              });
              host = document.createElement("div");
              host.className = "chat-diagram-measure";
              document.body.append(host);
              const render = async (layout: string) =>
                drawn((await mermaid.render(nextId(), layout, host)).svg);
              const [horizontal, vertical] = flowLayouts(diagram);
              drawing = bestLayout(
                await render(horizontal),
                vertical ? await render(vertical) : undefined,
                box,
              );
              cache.set(key, drawing);
              if (cache.size > 30) {
                const [oldest] = cache.keys();
                if (oldest !== undefined) cache.delete(oldest);
              }
            }
            if (alive) setResult({ source, drawing });
          },
          (e) => {
            if (alive)
              setResult({
                source,
                error: errorMessage(
                  e,
                  "도식을 아직 표시할 수 없어요. 작성이 끝나면 형식을 확인해 주세요.",
                ),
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
    <figure ref={figure} className="chat-block chat-diagram">
      <figcaption>도식</figcaption>
      {current?.drawing ? (
        <DiagramPicture drawing={current.drawing} />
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
