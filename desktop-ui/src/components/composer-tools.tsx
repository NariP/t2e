import { addonTabs, useInstalledAddons } from "@/features/addons/model";
import {
  Brain,
  Cloud,
  CloudSun,
  FileText,
  GitCompare,
  Globe,
  Image,
  ListChecks,
  Paperclip,
  Plus,
  Puzzle,
  WandSparkles,
} from "lucide-react";
import { useState } from "react";
import { Button } from "./ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "./ui/popover";
import { MenuButton } from "./ui/rows";
import { type PanelId, useWorkbench } from "./workbench";

const tools = [
  ["deployments", "배포 상황판", Cloud],
  ["browser", "브라우저", Globe],
  ["artifacts", "결과물", FileText],
  ["create", "생성 현황", Image],
  ["media", "소재 보기", Image],
  ["memory", "메모리", Brain],
  ["review", "상호 리뷰", GitCompare],
  ["polish", "윤문", WandSparkles],
  ["agents", "실행 현황", ListChecks],
  ["weather", "날씨", CloudSun],
] as const;

export function ComposerTools({ onAttach }: { onAttach?: () => void }) {
  const { open } = useWorkbench();
  const [expanded, setExpanded] = useState(false);
  const extra = addonTabs(useInstalledAddons().items);
  function choose(id: PanelId) {
    open(id);
    setExpanded(false);
  }
  return (
    <Popover open={expanded} onOpenChange={setExpanded}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          type="button"
          className="composer-tools-trigger"
          aria-label="추가 메뉴"
        >
          <Plus size={18} />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="composer-tools-popover"
        side="top"
        align="start"
        sideOffset={10}
        collisionPadding={12}
        aria-label="추가 메뉴"
      >
        {onAttach && (
          <MenuButton
            type="button"
            onClick={() => {
              setExpanded(false);
              onAttach();
            }}
          >
            <Paperclip size={15} />
            <span>파일 첨부</span>
          </MenuButton>
        )}
        {tools.map(([id, label, Icon]) => (
          <MenuButton key={id} type="button" onClick={() => choose(id)}>
            <Icon size={15} />
            <span>{label}</span>
          </MenuButton>
        ))}
        {extra.map((tab) => (
          <MenuButton key={tab.id} type="button" onClick={() => choose(tab.id)}>
            <Puzzle size={15} />
            <span>{tab.title}</span>
          </MenuButton>
        ))}
      </PopoverContent>
    </Popover>
  );
}
