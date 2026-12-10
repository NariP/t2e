import type { Provider } from "@/lib/providers";
export function AgentMark({ provider }: { provider: Provider }) {
  return (
    <span className={`agent-mark ${provider}`} aria-hidden="true">
      <img src={`/brand/${provider}.svg`} alt="" width={22} height={22} />
    </span>
  );
}
