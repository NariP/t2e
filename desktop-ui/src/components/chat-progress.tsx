import "./chat-progress.css";

export function ChatProgress({ children }: { children: string }) {
  return (
    <output className="chat-progress" data-inline="span">
      <span className="chat-progress-dots" aria-hidden="true">
        <i />
        <i />
        <i />
      </span>
      {children}
    </output>
  );
}
