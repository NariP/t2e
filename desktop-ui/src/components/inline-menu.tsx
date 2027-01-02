import { useText } from "@/features/organizations/language";
import { Fragment, type ReactNode, type Ref } from "react";
import { Item } from "./ui/rows";
import "./inline-menu.css";

export type InlineMenuItem = {
  key: string;
  group: string;
  name: string;
  kind: string;
  description: string;
};

export function InlineMenu({
  id,
  label,
  items,
  selected = -1,
  onPick,
  touch,
  children,
  ref,
}: {
  id?: string;
  label: string;
  items: readonly InlineMenuItem[];
  selected?: number;
  onPick: (index: number) => void;
  touch?: boolean;
  children?: ReactNode;
  ref?: Ref<HTMLDivElement>;
}) {
  const t = useText();
  const active = items[selected];
  return (
    <div className="slash-menu" data-touch={touch || undefined}>
      {/* biome-ignore lint/a11y/useSemanticElements: 입력칸이 aria-activedescendant로 조작하는 자동완성 목록이다. 네이티브 select로는 이 팝업을 만들 수 없다 */}
      {/* biome-ignore lint/a11y/useFocusableInteractive: 입력칸이 aria-activedescendant로 조작하는 자동완성 목록이다. 네이티브 select로는 이 팝업을 만들 수 없다 */}
      <div className="inline-options" ref={ref} id={id} role="listbox" aria-label={label}>
        {items.map((item, index) => (
          <Fragment key={item.key}>
            {item.group !== items[index - 1]?.group && (
              <div className="inline-group" role="presentation">
                {item.group}
              </div>
            )}
            <Item
              size="sm"
              className="inline-option"
              id={id && `${id}-${index}`}
              type="button"
              // biome-ignore lint/a11y/useSemanticElements: 입력칸이 aria-activedescendant로 조작하는 자동완성 목록이다. 네이티브 select로는 이 팝업을 만들 수 없다
              role="option"
              aria-selected={index === selected}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onPick(index)}
            >
              <strong className="inline-name">{item.name}</strong>
              <small className="sr-only">{item.kind}</small>
              <span className="inline-description">{item.description}</span>
            </Item>
          </Fragment>
        ))}
      </div>
      {children}
      {active && !touch && (
        <div className="inline-footer">
          <span>{active.description}</span>
          <span>{t("↑↓ Move · Enter Choose · Esc Close", "↑↓ 이동 · Enter 선택 · Esc 닫기")}</span>
        </div>
      )}
    </div>
  );
}
