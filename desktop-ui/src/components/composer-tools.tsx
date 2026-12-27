import { addonTabs, useInstalledAddons } from "@/features/addons/model";
import { type Text, useDisplayLanguage, useText } from "@/features/organizations/language";
import {
  Brain,
  Cloud,
  CloudSun,
  FileText,
  GitCompare,
  Globe,
  Image,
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

const tools = (t: Text) =>
  [
    ["deployments", t("Deployment dashboard", "배포 대시보드"), Cloud],
    ["browser", t("Browser", "브라우저"), Globe],
    ["artifacts", t("Output", "결과물"), FileText],
    ["create", t("Creation status", "생성 현황"), Image],
    ["memory", t("Memory", "메모리"), Brain],
    ["review", t("Cross-review", "상호 리뷰"), GitCompare],
    ["polish", t("Polish", "윤문"), WandSparkles],
    ["weather", t("Weather", "날씨"), CloudSun],
  ] as const;

export function ComposerTools({ onAttach }: { onAttach?: () => void }) {
  const t = useText();
  const { open } = useWorkbench();
  const [expanded, setExpanded] = useState(false);
  const extra = addonTabs(useInstalledAddons().items, useDisplayLanguage());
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
          aria-label={t("More menu", "추가 메뉴")}
        >
          <Plus />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="composer-tools-popover"
        side="top"
        align="start"
        sideOffset={10}
        collisionPadding={12}
        aria-label={t("More menu", "추가 메뉴")}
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
            <span>{t("Attach files", "파일 첨부")}</span>
          </MenuButton>
        )}
        {tools(t).map(([id, label, Icon]) => (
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
