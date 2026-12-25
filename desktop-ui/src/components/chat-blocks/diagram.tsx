import { useText } from "@/features/organizations/language";
import { attempt } from "@/lib/attempt";
import { validateDiagram } from "@/lib/chat-blocks";
import { type Size, bestLayout, diagramBox, flowLayouts, sizedSvg } from "@/lib/diagram-fit";
import {
  diagramColors,
  diagramTheme,
  inDiagramTurn,
  renderDiagram,
  watchDiagramTheme,
} from "@/lib/diagram-render";
import { errorMessage } from "@/lib/error-text";
import { useEffect, useRef, useState } from "react";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "../ui/dialog";

type Drawing = Size & { uri: string };

const cache = new Map<string, Drawing>();
function drawn(clean: string): Drawing {
  const { svg, width, height } = sizedSvg(clean);
  return { uri: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`, width, height };
}
function DiagramPicture({ drawing }: { drawing: Drawing }) {
  const t = useText();
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          className="chat-diagram-open"
          aria-label={t("View diagram larger", "도식 크게 보기")}
        >
          <img
            src={drawing.uri}
            alt={t(
              "Chat diagram. See the diagram source for details.",
              "대화 도식. 상세 내용은 도식 원문에서 확인할 수 있어요.",
            )}
            width={drawing.width || undefined}
            height={drawing.height || undefined}
          />
        </Button>
      </DialogTrigger>
      <DialogContent className="chat-diagram-dialog">
        <DialogTitle>{t("Diagram", "도식")}</DialogTitle>
        <img src={drawing.uri} alt={t("Chat diagram, enlarged", "크게 본 대화 도식")} />
      </DialogContent>
    </Dialog>
  );
}
export default function ChatDiagram({ source }: { source: string }) {
  const t = useText();
  const [result, setResult] = useState<{ source: string; drawing?: Drawing; error?: string }>();
  const figure = useRef<HTMLElement>(null);
  const [theme, setTheme] = useState(diagramTheme);
  useEffect(() => watchDiagramTheme(() => setTheme(diagramTheme())), []);
  useEffect(() => {
    let alive = true;
    const draw = async () => {
      if (!alive) return;
      await attempt(
        async () => {
          const diagram = validateDiagram(source);
          const colors = diagramColors();
          const box = diagramBox(figure.current?.clientWidth ?? 0, window.innerHeight);
          const key = JSON.stringify([source, theme, colors, box]);
          let drawing = cache.get(key);
          if (!drawing) {
            const [horizontal, vertical] = flowLayouts(diagram);
            const layouts = vertical ? [horizontal, vertical] : [horizontal];
            const [first = "", second] = await renderDiagram(layouts, colors);
            drawing = bestLayout(drawn(first), second ? drawn(second) : undefined, box);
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
              error: errorMessage(e, {
                en: "Can't show the diagram yet. Check its format once writing finishes.",
                ko: "도식을 아직 표시할 수 없어요. 작성이 끝나면 형식을 확인해 주세요.",
              }),
            });
        },
      );
    };
    const timer = setTimeout(() => void inDiagramTurn(draw), 400);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [source, theme]);
  const current = result?.source === source ? result : undefined;
  return (
    <figure ref={figure} className="chat-block chat-diagram">
      <figcaption>{t("Diagram", "도식")}</figcaption>
      {current?.drawing ? (
        <DiagramPicture drawing={current.drawing} />
      ) : (
        <output>{current?.error || t("Writing the diagram…", "도식 작성 중…")}</output>
      )}
      <details>
        <summary>{t("Diagram source", "도식 원문")}</summary>
        <pre>{source}</pre>
      </details>
    </figure>
  );
}
