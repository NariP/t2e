import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { attempt } from "../attempt";
const keys = {
  name: ["Name", "이름"],
  organization: ["Company", "회사"],
  "address-level2": ["City", "도시"],
  "country-name": ["Country", "국가"],
} as const;
type Key = keyof typeof keys;
type Profile = Partial<Record<Key, string>>;
type Review = {
  ticket: string;
  url: string;
  fields: Array<{ ref: number; key: Key; value: string }>;
};
export function ContactForm({ org, tab, ko }: { org: string; tab?: string; ko: boolean }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  async function run(work: () => Promise<void>) {
    setBusy(true);
    setNotice("");
    await attempt(
      async () => {
        await work();
      },
      async (cause) => {
        setReview(null);
        setNotice(String(cause));
      },
      async () => {
        setBusy(false);
      },
    );
  }
  const form = <T,>(action: Record<string, unknown>) => invoke<T>("browser_form", { org, action });
  return (
    <div>
      <Button
        variant="outline"
        disabled={busy}
        onClick={() =>
          void run(async () => {
            setReview(null);
            setProfile(await form<Profile>({ kind: "read" }));
          })
        }
      >
        {ko ? "내 정보 수정" : "Edit contact profile"}
      </Button>{" "}
      {tab && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              setProfile(null);
              setSelected([]);
              setReview(await form<Review>({ kind: "preview", tab }));
            })
          }
        >
          {ko ? "채울 항목 검토" : "Review contact fields"}
        </Button>
      )}
      {profile && (
        <form
          className="flex flex-col items-start gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await form({ kind: "save", profile });
              setProfile(null);
              setNotice(ko ? "내 정보를 저장했어요." : "Contact profile saved.");
            });
          }}
        >
          {(Object.keys(keys) as Key[]).map((key) => (
            <label key={key} className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
              {keys[key][ko ? 1 : 0]}
              <Input
                value={profile[key] ?? ""}
                maxLength={160}
                onChange={(e) => setProfile({ ...profile, [key]: e.target.value })}
              />
            </label>
          ))}
          <Button type="submit" disabled={busy}>
            {ko ? "내 정보 저장" : "Save contact profile"}
          </Button>{" "}
          <Button type="button" variant="ghost" onClick={() => setProfile(null)}>
            {ko ? "취소" : "Cancel"}
          </Button>
        </form>
      )}
      {review && (
        <fieldset className="flex flex-col items-start gap-3 self-stretch rounded-lg border border-border p-3">
          <legend className="px-1 text-[13px] font-medium">{new URL(review.url).origin}</legend>
          {review.fields.length === 0 && (
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {ko
                ? "저장된 내 정보와 일치하는 빈 입력란이 없어요."
                : "No empty fields match your saved contact profile."}
            </p>
          )}
          {review.fields.map((row) => (
            <Checkbox
              key={row.ref}
              checked={selected.includes(row.ref)}
              onChange={(checked) =>
                setSelected((ids) =>
                  checked ? [...ids, row.ref] : ids.filter((i) => i !== row.ref),
                )
              }
            >
              {keys[row.key][ko ? 1 : 0]} · {row.value}
            </Checkbox>
          ))}
          <Button
            disabled={busy || selected.length === 0}
            onClick={() =>
              void run(async () => {
                const result = await form<{ filled: number }>({
                  kind: "fill",
                  tab,
                  ticket: review.ticket,
                  refs: selected,
                });
                setReview(null);
                setNotice(
                  ko ? `${result.filled}개를 채웠어요.` : `Filled ${result.filled} fields.`,
                );
              })
            }
          >
            {ko ? "선택 항목 채우기" : "Fill selected fields"}
          </Button>{" "}
          <Button variant="ghost" onClick={() => setReview(null)}>
            {ko ? "취소" : "Cancel"}
          </Button>
        </fieldset>
      )}
      {notice && <output className="text-[13px] text-muted-foreground">{notice}</output>}
    </div>
  );
}
