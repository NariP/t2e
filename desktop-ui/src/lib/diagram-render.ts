import DOMPurify from "dompurify";
import { optionalRead } from "./error-text";

let queue: Promise<unknown> = Promise.resolve();
let serial = 0;
const loadMermaid = async () => (await import("mermaid")).default;

export const diagramTheme = () =>
  `${document.documentElement.className}|${document.documentElement.dataset.theme ?? ""}`;

export function watchDiagramTheme(changed: () => void) {
  const observer = new MutationObserver(changed);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["class", "data-theme"],
  });
  return () => observer.disconnect();
}

export function diagramColors() {
  const css = getComputedStyle(document.documentElement);
  const color = (name: string) => css.getPropertyValue(name).trim();
  return {
    primaryColor: color("--status-info-surface"),
    primaryTextColor: color("--foreground"),
    primaryBorderColor: color("--border"),
    lineColor: color("--muted-foreground"),
    background: color("--background"),
    secondaryColor: color("--status-success-surface"),
    tertiaryColor: color("--status-warning-surface"),
  };
}

export function inDiagramTurn<T>(work: () => Promise<T>): Promise<T> {
  const turn = optionalRead(queue).then(work);
  queue = turn;
  return turn;
}

export async function renderDiagram(layouts: string[], colors = diagramColors()) {
  const mermaid = await loadMermaid();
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
  const host = document.createElement("div");
  host.className = "chat-diagram-measure";
  document.body.append(host);
  try {
    const drawings: string[] = [];
    for (const layout of layouts) {
      serial += 1;
      const { svg } = await mermaid.render(`t2e-diagram-${serial}`, layout, host);
      drawings.push(
        DOMPurify.sanitize(svg, {
          USE_PROFILES: { svg: true, svgFilters: true },
          FORBID_TAGS: ["foreignObject", "script", "a", "image"],
          FORBID_ATTR: ["href", "xlink:href"],
        }),
      );
    }
    return drawings;
  } finally {
    host.remove();
  }
}
