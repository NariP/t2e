import { cacheRate, contextUsage, isCompacting } from "@/lib/context-usage";
import type { Session } from "@/lib/workspace";
import { ListCollapse } from "lucide-react";
import { useState } from "react";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "./ui/dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./ui/tooltip";
import "./context-indicator.css";

export function ContextUsageDetails({ session }: { session?: Session }) {
  const { used, limit, percent } = contextUsage(session?.usage);
  return (
    <section className="context-usage-details">
      <strong>{percent === null ? "남은 비율 미확인" : `${100 - percent}% 남음`}</strong>
      <p>
        {used === null
          ? "아직 실행기가 컨텍스트 수치를 보내지 않았어요."
          : `${used.toLocaleString()}${limit === null ? "" : ` / ${limit.toLocaleString()}`} 토큰 사용 · 마지막 보고 기준`}
      </p>
      <p>현재 대화를 이해하는 데 쓰는 공간이에요. 구독 사용 한도와는 별개예요.</p>
      <p>
        {(() => {
          const rate = cacheRate(session?.usage);
          return rate === null
            ? "캐시 적중률 미확인"
            : `캐시 적중률 ${rate}% · 마지막 요청에서 다시 읽은 입력 중 캐시로 처리된 비율이에요. 높을수록 빠르고 사용량을 덜 써요.`;
        })()}
      </p>
    </section>
  );
}
export function ContextIndicator({ session }: { session?: Session }) {
  const [expanded, setExpanded] = useState(false);
  const { percent } = contextUsage(session?.usage);
  const remaining = percent === null ? null : 100 - percent;
  const rate = cacheRate(session?.usage);
  const label = `컨텍스트 ${remaining === null ? "잔여량 미확인" : `${remaining}% 남음`}${rate === null ? "" : ` · 캐시 적중 ${rate}%`}`;

  return (
    <>
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              type="button"
              className="context-indicator"
              aria-label={label}
              onClick={() => setExpanded(true)}
            >
              <svg width="16" height="16" viewBox="0 0 20 20" aria-hidden="true">
                <circle className="context-ring-track" cx="10" cy="10" r="7" />
                {remaining !== null && (
                  <circle
                    className="context-ring-value"
                    cx="10"
                    cy="10"
                    r="7"
                    pathLength="100"
                    strokeDasharray={`${remaining} 100`}
                    transform="rotate(-90 10 10)"
                  />
                )}
              </svg>
            </Button>
          </TooltipTrigger>
          <TooltipContent className="context-tooltip" side="top" sideOffset={8}>
            {label}
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
      <Dialog open={expanded} onOpenChange={setExpanded}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>대화 컨텍스트</DialogTitle>
          </DialogHeader>
          <ContextUsageDetails session={session} />
        </DialogContent>
      </Dialog>
    </>
  );
}
export function CompactionNotice({ session }: { session?: Session }) {
  return isCompacting(session) ? (
    <output data-block="div" className="compaction-notice">
      <ListCollapse size={15} aria-hidden="true" />
      <span>대화 최적화 중 · 몇 분 정도 걸릴 수 있습니다</span>
    </output>
  ) : null;
}
