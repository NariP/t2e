import { DEFAULT_TIER_PRESET, type TierPresetList } from "@/features/organizations/tier-presets";
import { Trash2 } from "lucide-react";
import { useState } from "react";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Select } from "./ui/select";

type Naming = { kind: "create" | "copy" | "rename"; name: string };
const NAMING_ACTION: Record<Naming["kind"], string> = {
  create: "추가",
  copy: "복제",
  rename: "이름 저장",
};

export type PresetChange =
  | { operation: "create"; name: string; from?: string }
  | { operation: "rename"; id: string; name: string }
  | { operation: "remove"; id: string };

function usage(list: TierPresetList, preset: string, bots: number) {
  const elsewhere = Object.keys(list.bots).length;
  const count =
    preset === DEFAULT_TIER_PRESET
      ? Math.max(0, bots - elsewhere)
      : Object.values(list.bots).filter((id) => id === preset).length;
  return count ? `봇 ${count}개가 이 프리셋을 써요.` : "이 프리셋을 쓰는 봇이 없어요.";
}

export function TierPresetBar({
  list,
  preset,
  bots,
  busy,
  locked,
  onPick,
  onChange,
}: {
  list: TierPresetList;
  preset: string;
  bots: number;
  busy: boolean;
  locked: boolean;
  onPick: (id: string) => void;
  onChange: (change: PresetChange) => Promise<boolean>;
}) {
  const [naming, setNaming] = useState<Naming | null>(null);
  const [removing, setRemoving] = useState(false);
  const isDefault = preset === DEFAULT_TIER_PRESET;
  const current = list.presets.find((item) => item.id === preset);
  const disabled = busy || locked;
  async function submit() {
    if (!naming) return;
    const name = naming.name.trim();
    const changes: Record<Naming["kind"], PresetChange> = {
      create: { operation: "create", name },
      copy: { operation: "create", name, from: preset },
      rename: { operation: "rename", id: preset, name },
    };
    if (await onChange(changes[naming.kind])) setNaming(null);
  }
  return (
    <>
      <div className="settings-row">
        <div className="settings-label">
          <span>프리셋</span>
          <small>
            {locked
              ? "저장하거나 변경을 취소한 뒤 다른 프리셋을 고를 수 있어요."
              : usage(list, preset, bots)}
          </small>
        </div>
        <div className="model-tier-cell max-w-full justify-end">
          <Select
            compact
            label="고칠 프리셋"
            value={preset}
            disabled={disabled}
            onValueChange={(id) => {
              setRemoving(false);
              onPick(id);
            }}
            options={list.presets.map((item) => ({ value: item.id, label: item.name }))}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => setNaming({ kind: "create", name: "" })}
          >
            새 프리셋
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => setNaming({ kind: "copy", name: `${current?.name ?? ""} 복사본` })}
          >
            복제
          </Button>
          {!isDefault && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => setNaming({ kind: "rename", name: current?.name ?? "" })}
            >
              이름 바꾸기
            </Button>
          )}
          {!isDefault && !removing && (
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              className="settings-icon-danger"
              disabled={disabled}
              aria-label={`${current?.name ?? "프리셋"} 삭제`}
              title="프리셋 삭제"
              onClick={() => setRemoving(true)}
            >
              <Trash2 />
            </Button>
          )}
        </div>
      </div>
      {removing && !isDefault && (
        <div className="settings-row">
          <div className="settings-label">
            <span>{current?.name} 프리셋을 지울까요?</span>
            <small>이 프리셋을 쓰던 봇은 기본 프리셋으로 돌아가요.</small>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={() =>
                void onChange({ operation: "remove", id: preset }).then(() => setRemoving(false))
              }
            >
              삭제 확인
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setRemoving(false)}>
              취소
            </Button>
          </div>
        </div>
      )}
      {naming && (
        <form
          className="settings-row"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Input
            className="max-w-72 flex-1"
            aria-label="프리셋 이름"
            placeholder="프리셋 이름 (예: 절약)"
            autoFocus
            value={naming.name}
            onChange={(event) => setNaming({ ...naming, name: event.target.value })}
          />
          <div className="flex items-center gap-1.5">
            <Button type="submit" size="sm" disabled={busy || !naming.name.trim()}>
              {NAMING_ACTION[naming.kind]}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setNaming(null)}>
              취소
            </Button>
          </div>
        </form>
      )}
    </>
  );
}
