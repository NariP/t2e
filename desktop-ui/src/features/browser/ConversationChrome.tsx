import { Button } from "@/components/ui/button";
import { Select } from "@/components/ui/select";
import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
import { attempt } from "../attempt";
import { PairedChrome } from "./PairedChrome";
type Thread = { id: string; title: string; name: string };
export function ConversationChrome({ org, url, ko }: { org: string; url: string; ko: boolean }) {
  const [threads, set] = useState<Thread[] | null>(null);
  const [target, choose] = useState("");
  const [error, fail] = useState("");
  const [busy, block] = useState(false);
  async function run(work: () => Promise<void>) {
    if (busy) return;
    block(true);
    fail("");
    await attempt(
      work,
      async (e) => fail(String(e)),
      async () => block(false),
    );
  }
  return (
    <section className="flex flex-col items-start justify-items-start gap-3">
      <Button
        variant="ghost"
        disabled={busy}
        onClick={() =>
          run(async () =>
            set(
              await invoke<Thread[]>("jobs_control", {
                action: { kind: "conversations", organization: org },
              }),
            ),
          )
        }
      >
        {ko ? "대화별 Chrome 탭 그룹" : "Conversation Chrome groups"}
      </Button>
      {threads && (
        <>
          <label className="flex w-full flex-col gap-1.5 text-[13px] font-medium">
            {ko ? "그룹에 연결할 대화" : "Conversation for tab group"}
            <Select
              label={ko ? "그룹에 연결할 대화" : "Conversation for tab group"}
              value={target}
              onValueChange={choose}
              options={[
                { value: "", label: ko ? "대화 선택" : "Select conversation" },
                ...threads.map((t) => ({ value: t.id, label: `${t.name} · ${t.title}` })),
              ]}
            />
          </label>
          {target && (
            <PairedChrome
              org={org}
              url={url.split(/[?#]/, 1)[0] ?? ""}
              thread={target}
              ko={ko}
              label={ko ? "대화 그룹에 새 탭 열기" : "Open new tab in conversation group"}
            />
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
