import { Suspense, lazy } from "react";

const ChatDiagram = lazy(() => import("./diagram"));

export function AgentDiagram({ source, title }: { source: string; title?: string }) {
  return (
    <section className="agent-ui-card">
      {title && <h3>{title}</h3>}
      <Suspense fallback={<div className="chat-diagram-loading">도식을 그리는 중...</div>}>
        <ChatDiagram source={source} />
      </Suspense>
    </section>
  );
}
