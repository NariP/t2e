export const CONTEXT_BUDGET_TOKENS = 130000;

export class CompactionGate {
  private above = false;
  crossed(usedTokens: number): boolean {
    const above = usedTokens >= CONTEXT_BUDGET_TOKENS;
    const opened = above && !this.above;
    this.above = above;
    return opened;
  }
}
